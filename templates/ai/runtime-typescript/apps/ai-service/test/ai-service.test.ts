import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AI_PERMISSIONS,
  S2S_HEADERS,
  type WorkspaceRole,
  buildS2sCanonicalBytes,
  validateRawRequestTarget,
} from '{{PROJECT_SCOPE}}/ai-contracts';
import { buildAiApp } from '../src/app.js';
import {
  ByokCredentialCache,
  LocalFileMlKemKeyProvider,
  generateLocalKeypairRecord,
} from '../src/crypto/index.js';
import type {
  CreateJobWithOutboxInput,
  JobOutboxRecord,
  JobRecord,
  JobStepRecord,
  ModelSettingsRecord,
  OperationalDb,
  StoredCredentialRow,
  VectorDb,
  VectorIndexRecord,
} from '../src/db/ports.js';
import { createBullMqRedisConnection } from '../src/jobs/bullmq.js';
import { runOutboxDispatchTick } from '../src/jobs/dispatcher.js';
import { AmbiguousStepOutcomeError, runIdempotentStep } from '../src/jobs/step-runner.js';
import { assertNoSecretsInJobPayload } from '../src/jobs/types.js';
import { chunkDocumentText, validateUploadMetadata } from '../src/ingestion/chunker.js';
import { assertProviderCapability } from '../src/providers/catalog.js';
import { discoverProviderModels } from '../src/providers/model-discovery.js';
import { S2sKeyRing } from '../src/security/s2s-keyring.js';
import { verifyS2sRequest } from '../src/security/s2s-verifier.js';
import { loadMigrationSettings, loadRuntimeSettings } from '../src/settings.js';
import { LocalDocumentStorage } from '../src/storage/local-fs.js';

const tmpDirs: string[] = [];
afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function makeKeyRingJson(
  entries: Array<{
    keyId: string;
    keyVersion: number;
    secret: Buffer;
    status: 'active' | 'verify_only' | 'retired';
  }>
): string {
  return JSON.stringify({
    format: 'cws-s2s-keys-v1',
    keys: entries.map((e) => ({
      keyId: e.keyId,
      keyVersion: e.keyVersion,
      secretBase64: e.secret.toString('base64'),
      status: e.status,
    })),
  });
}

function signS2sHeaders(params: {
  keyId: string;
  keyVersion: number;
  secret: Buffer;
  method: string;
  rawRequestTarget: string;
  rawBody: string;
  timestamp?: string;
  nonce?: string;
  requestId?: string;
  userId?: string;
  workspaceId?: string;
  workspaceRole?: WorkspaceRole;
  permissions?: string[];
}): Record<string, string> {
  const timestamp = params.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = params.nonce ?? `nonce_${crypto.randomBytes(16).toString('hex')}`;
  const requestId = params.requestId ?? crypto.randomUUID();
  const userId = params.userId ?? 'usr_alice';
  const workspaceId = params.workspaceId ?? 'ws_user_usr_alice';
  const workspaceRole: WorkspaceRole = params.workspaceRole ?? 'WORKSPACE_ADMIN';
  const permissions = params.permissions ?? [
    AI_PERMISSIONS.CREDENTIALS_MANAGE,
    AI_PERMISSIONS.DATA_DELETE,
  ];
  const bodySha256Hex = crypto.createHash('sha256').update(params.rawBody, 'utf8').digest('hex');
  const canonical = buildS2sCanonicalBytes({
    keyId: params.keyId,
    keyVersion: params.keyVersion,
    method: params.method,
    rawRequestTarget: params.rawRequestTarget,
    bodySha256Hex,
    timestamp,
    nonce,
    requestId,
    userId,
    workspaceId,
    workspaceRole,
    permissions,
  });
  const sig = crypto.createHmac('sha256', params.secret).update(canonical).digest('hex');
  return {
    [S2S_HEADERS.keyId]: params.keyId,
    [S2S_HEADERS.keyVersion]: String(params.keyVersion),
    [S2S_HEADERS.timestamp]: timestamp,
    [S2S_HEADERS.nonce]: nonce,
    [S2S_HEADERS.requestId]: requestId,
    [S2S_HEADERS.userId]: userId,
    [S2S_HEADERS.workspaceId]: workspaceId,
    [S2S_HEADERS.workspaceRole]: workspaceRole,
    [S2S_HEADERS.workspacePermissions]: permissions.join(','),
    [S2S_HEADERS.signature]: sig,
  };
}

function createInMemoryOperationalDb(): OperationalDb & {
  nonces: Set<string>;
  jobs: Map<string, JobRecord>;
  outbox: Map<string, JobOutboxRecord>;
  steps: Map<string, JobStepRecord>;
  creds: Map<string, StoredCredentialRow>;
  failNextNonce: boolean;
  failNextCredMeta: boolean;
} {
  const nonces = new Set<string>();
  const jobs = new Map<string, JobRecord>();
  const outbox = new Map<string, JobOutboxRecord>();
  const steps = new Map<string, JobStepRecord>();
  const creds = new Map<string, StoredCredentialRow>();
  const settings = new Map<string, ModelSettingsRecord>();

  const db = {
    kind: 'postgres' as const,
    nonces,
    jobs,
    outbox,
    steps,
    creds,
    failNextNonce: false,
    failNextCredMeta: false,
    async healthCheck() {},
    async close() {},
    async registerNonce(input: { keyId: string; keyVersion: number; nonce: string }) {
      if (db.failNextNonce) throw new Error('db down');
      const k = `${input.keyId}:${input.keyVersion}:${input.nonce}`;
      if (nonces.has(k)) return false;
      nonces.add(k);
      return true;
    },
    async getAuthoritativeCredentialMeta(workspaceId: string, provider: string) {
      if (db.failNextCredMeta) throw new Error('db down');
      return creds.get(`${workspaceId}:${provider}`)?.meta ?? null;
    },
    async getCredentialRow(workspaceId: string, provider: string) {
      return creds.get(`${workspaceId}:${provider}`) ?? null;
    },
    async listCredentialRows(workspaceId: string) {
      return Array.from(creds.values()).filter((r) => r.meta.workspaceId === workspaceId);
    },
    async upsertCredentialEnvelope(params: {
      envelope: NonNullable<StoredCredentialRow['envelope']>;
      keyHint: string;
      status?: StoredCredentialRow['meta']['status'];
    }) {
      const k = `${params.envelope.workspaceId}:${params.envelope.provider}`;
      const existing = creds.get(k);
      const row: StoredCredentialRow = {
        meta: {
          id: params.envelope.credentialId,
          workspaceId: params.envelope.workspaceId,
          provider: params.envelope.provider,
          status: params.status ?? 'active',
          credentialVersion: (existing?.meta.credentialVersion ?? 0) + 1,
          kemKeyVersion: params.envelope.kemKeyVersion,
        },
        keyHint: params.keyHint,
        kemKeyId: params.envelope.kemKeyId,
        validatedAt: new Date(),
        revokedAt: null,
        deletedAt: null,
        envelope: params.envelope,
      };
      creds.set(k, row);
      return row;
    },
    async tombstoneCredential(
      workspaceId: string,
      provider: string,
      nextStatus: 'revoked' | 'invalid' | 'deleted'
    ) {
      const k = `${workspaceId}:${provider}`;
      const existing = creds.get(k);
      if (!existing) return null;
      const updated: StoredCredentialRow = {
        ...existing,
        meta: {
          ...existing.meta,
          status: nextStatus,
          credentialVersion: existing.meta.credentialVersion + 1,
        },
        keyHint: nextStatus === 'deleted' ? null : existing.keyHint,
        envelope: nextStatus === 'deleted' ? null : existing.envelope,
        revokedAt: nextStatus === 'revoked' ? new Date() : existing.revokedAt,
        deletedAt: nextStatus === 'deleted' ? new Date() : existing.deletedAt,
      };
      creds.set(k, updated);
      return updated;
    },
    async getModelSettings(workspaceId: string) {
      return settings.get(workspaceId) ?? null;
    },
    async upsertModelSettings(s: Omit<ModelSettingsRecord, 'updatedAt'>) {
      const rec = { ...s, updatedAt: new Date() };
      settings.set(s.workspaceId, rec);
      return rec;
    },
    async createJobWithOutbox(input: CreateJobWithOutboxInput) {
      const now = new Date();
      for (const j of jobs.values()) {
        if (j.workspaceId === input.workspaceId && j.idempotencyKey === input.idempotencyKey) {
          const obx = Array.from(outbox.values()).find((o) => o.jobId === j.id)!;
          return { job: j, outbox: obx, deduplicated: true };
        }
      }
      const job: JobRecord = {
        id: input.jobId,
        workspaceId: input.workspaceId,
        kind: input.kind,
        idempotencyKey: input.idempotencyKey,
        status: 'queued',
        outboxConfirmed: true,
        progress: null,
        resultRef: null,
        lastErrorSanitized: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      const obx: JobOutboxRecord = {
        id: input.outboxId,
        jobId: input.jobId,
        workspaceId: input.workspaceId,
        queueName: input.queueName,
        jobType: input.kind,
        idempotencyKey: input.idempotencyKey,
        payloadJson: input.payloadRef,
        status: 'pending',
        attempts: 0,
        maxAttempts: input.maxAttempts,
        nextAttemptAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        lastErrorSanitized: null,
        dispatchedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      jobs.set(job.id, job);
      outbox.set(obx.id, obx);
      return { job, outbox: obx, deduplicated: false };
    },
    async getJobWithDetails(workspaceId: string, jobId: string) {
      const job = jobs.get(jobId);
      if (!job || job.workspaceId !== workspaceId) return null;
      return {
        job,
        outbox: Array.from(outbox.values()).find((o) => o.jobId === jobId) ?? null,
        steps: Array.from(steps.values()).filter((s) => s.jobId === jobId),
      };
    },
    async claimJobForWorker(jobId: string) {
      const job = jobs.get(jobId);
      if (!job) return 'busy_or_missing' as const;
      if (job.status === 'completed') return 'already_completed' as const;
      if (job.status === 'queued' || job.status === 'failed') {
        job.status = 'running';
        return 'claimed' as const;
      }
      return 'busy_or_missing' as const;
    },
    async updateJobStatus(params: {
      jobId: string;
      status: JobRecord['status'];
      progress?: number | null;
    }) {
      const job = jobs.get(params.jobId);
      if (job) {
        job.status = params.status;
        if (params.progress !== undefined) job.progress = params.progress;
      }
    },
    async claimPendingOutboxBatch(batchSize: number, leaseToken: string, leaseMs: number) {
      const now = Date.now();
      const claimed: JobOutboxRecord[] = [];
      for (const row of outbox.values()) {
        if (claimed.length >= batchSize) break;
        if (
          (row.status === 'pending' && row.nextAttemptAt.getTime() <= now) ||
          (row.status === 'leased' && (row.leaseExpiresAt?.getTime() ?? 0) <= now)
        ) {
          row.status = 'leased';
          row.leaseToken = leaseToken;
          row.leaseExpiresAt = new Date(now + leaseMs);
          claimed.push(row);
        }
      }
      return claimed;
    },
    async markOutboxDispatched(outboxId: string, leaseToken: string) {
      const row = outbox.get(outboxId);
      if (row && row.leaseToken === leaseToken) {
        row.status = 'dispatched';
        row.dispatchedAt = new Date();
        row.leaseToken = null;
      }
    },
    async markOutboxFailed(params: {
      outboxId: string;
      leaseToken: string;
      attempts: number;
      terminal: boolean;
      nextAttemptAt: Date;
      errorCode: string;
      errorSanitized: string;
    }) {
      const row = outbox.get(params.outboxId);
      if (row && row.leaseToken === params.leaseToken) {
        row.status = params.terminal ? 'failed_terminal' : 'pending';
        row.attempts = params.attempts;
        row.nextAttemptAt = params.nextAttemptAt;
        row.lastErrorCode = params.errorCode;
        row.lastErrorSanitized = params.errorSanitized;
        row.leaseToken = null;
      }
    },
    async reconcileOrphanJobs() {
      return 0;
    },
    async getOutboxLagCount() {
      return Array.from(outbox.values()).filter(
        (o) => o.status === 'pending' || o.status === 'leased'
      ).length;
    },
    async getJobStep(jobId: string, stepKey: string) {
      return steps.get(`${jobId}:${stepKey}`) ?? null;
    },
    async upsertJobStep(step: Omit<JobStepRecord, 'updatedAt'>) {
      steps.set(`${step.jobId}:${step.stepKey}`, { ...step, updatedAt: new Date() });
    },
    async createDocument(doc: Parameters<OperationalDb['createDocument']>[0]) {
      return { ...doc, createdAt: new Date(), updatedAt: new Date() };
    },
    async getDocument() {
      return null;
    },
    async deleteDocumentCascade() {
      return null;
    },
    async saveDocumentChunks() {},
    async listDocumentChunks() {
      return [];
    },
    async ensureConversation() {},
    async appendMessage(msg: Parameters<OperationalDb['appendMessage']>[0]) {
      return { ...msg, createdAt: new Date() };
    },
    async listMessages() {
      return [];
    },
    async recordUsage() {},
    async purgeWorkspaceOperationalData() {
      return [];
    },
    async cleanupExpiredRecords() {
      return { noncesDeleted: 0, outboxDeleted: 0, jobsDeleted: 0 };
    },
  };
  return db as unknown as OperationalDb & typeof db;
}

function createInMemoryVectorDb(): VectorDb {
  const indexes = new Map<string, VectorIndexRecord>();
  return {
    kind: 'postgres',
    async healthCheck() {},
    async close() {},
    async listIndexes() {
      return Array.from(indexes.values());
    },
    async getIndex(id) {
      return indexes.get(id) ?? null;
    },
    async createIndex(input) {
      const rec = { ...input, createdAt: new Date(), updatedAt: new Date() };
      indexes.set(input.id, rec);
      return rec;
    },
    async activateIndex(id) {
      const rec = indexes.get(id);
      if (!rec) throw new Error('not found');
      rec.status = 'active';
      return rec;
    },
    async upsertEmbeddings() {},
    async search() {
      return [];
    },
    async deleteByDocument() {},
    async deleteByWorkspace() {},
  };
}

describe('Phase 3 TypeScript AI Service', () => {
  it('enforces runtime vs migration credential isolation in settings', () => {
    const keyRing = makeKeyRingJson([
      { keyId: 'k1', keyVersion: 1, secret: crypto.randomBytes(32), status: 'active' },
    ]);
    const runtime = loadRuntimeSettings({
      NODE_ENV: 'development',
      AI_OPERATIONAL_DATABASE_URL: 'postgresql://ai_op_runtime:pw@localhost:5432/app',
      AI_VECTOR_DATABASE_URL: 'postgresql://ai_vec_runtime:pw@localhost:5432/app',
      AI_REDIS_URL: 'redis://127.0.0.1:6380',
      AI_INSTALLATION_ID: 'inst_test',
      AI_S2S_KEYS_JSON: keyRing,
    });
    expect(runtime.operationalDbUrl).toContain('ai_op_runtime');
    expect(() =>
      loadRuntimeSettings({
        NODE_ENV: 'production',
        AI_OPERATIONAL_DATABASE_URL: 'postgresql://ai_op_runtime:pw@db/app',
        AI_VECTOR_DATABASE_URL: 'postgresql://ai_vec_runtime:pw@db/app',
        AI_OPERATIONAL_MIGRATION_URL: 'postgresql://ai_op_migrator:pw@db/app',
        AI_REDIS_URL: 'redis://ai-redis:6379',
        AI_INSTALLATION_ID: 'inst_test',
        AI_S2S_KEYS_JSON: keyRing,
      })
    ).toThrow(/Migration-only credentials/);
    expect(() => loadMigrationSettings({})).toThrow(/AI_OPERATIONAL_MIGRATION_URL/);
  });

  it('rejects short/placeholder S2S keys and enforces key rotation lifecycle', async () => {
    expect(
      () =>
        new S2sKeyRing(
          makeKeyRingJson([
            { keyId: 'short', keyVersion: 1, secret: crypto.randomBytes(16), status: 'active' },
          ])
        )
    ).toThrow(/at least 32 bytes/);
    expect(
      () =>
        new S2sKeyRing(
          JSON.stringify({
            format: 'cws-s2s-keys-v1',
            keys: [
              {
                keyId: 'bad',
                keyVersion: 1,
                secretBase64: 'replace-with-32-byte-secret-please-1234567890',
                status: 'active',
              },
            ],
          })
        )
    ).toThrow(/placeholder/);

    const oldSecret = crypto.randomBytes(32);
    const newSecret = crypto.randomBytes(32);
    const retiredSecret = crypto.randomBytes(32);
    const ring = new S2sKeyRing(
      makeKeyRingJson([
        { keyId: 's2s', keyVersion: 1, secret: retiredSecret, status: 'retired' },
        { keyId: 's2s', keyVersion: 2, secret: oldSecret, status: 'verify_only' },
        { keyId: 's2s', keyVersion: 3, secret: newSecret, status: 'active' },
      ])
    );
    const db = createInMemoryOperationalDb();

    // verify_only accepted during overlap
    const hOld = signS2sHeaders({
      keyId: 's2s',
      keyVersion: 2,
      secret: oldSecret,
      method: 'GET',
      rawRequestTarget: '/v1/models?a=&a=1',
      rawBody: '',
    });
    const ctx = await verifyS2sRequest({
      method: 'GET',
      rawRequestTarget: '/v1/models?a=&a=1',
      rawBody: Buffer.alloc(0),
      headers: hOld,
      protocol: 'https',
      requireHttps: true,
      keyRing: ring,
      replayStore: db,
      maxSkewSeconds: 60,
      replayRetentionSeconds: 240,
    });
    expect(ctx.keyVersion).toBe(2);

    // Duplicate nonce rejected even if Redis does not exist (durable DB store!)
    await expect(
      verifyS2sRequest({
        method: 'GET',
        rawRequestTarget: '/v1/models?a=&a=1',
        rawBody: Buffer.alloc(0),
        headers: hOld,
        protocol: 'https',
        requireHttps: true,
        keyRing: ring,
        replayStore: db,
        maxSkewSeconds: 60,
        replayRetentionSeconds: 240,
      })
    ).rejects.toMatchObject({ code: 'REPLAY_DETECTED', statusCode: 401 });

    // Retired key rejected
    const hRet = signS2sHeaders({
      keyId: 's2s',
      keyVersion: 1,
      secret: retiredSecret,
      method: 'GET',
      rawRequestTarget: '/v1/models',
      rawBody: '',
    });
    await expect(
      verifyS2sRequest({
        method: 'GET',
        rawRequestTarget: '/v1/models',
        rawBody: Buffer.alloc(0),
        headers: hRet,
        protocol: 'https',
        requireHttps: true,
        keyRing: ring,
        replayStore: db,
        maxSkewSeconds: 60,
        replayRetentionSeconds: 240,
      })
    ).rejects.toMatchObject({ code: 'UNKNOWN_S2S_KEY', statusCode: 401 });

    // DB outage fails closed with 503
    db.failNextNonce = true;
    const hNew = signS2sHeaders({
      keyId: 's2s',
      keyVersion: 3,
      secret: newSecret,
      method: 'GET',
      rawRequestTarget: '/v1/models',
      rawBody: '',
    });
    await expect(
      verifyS2sRequest({
        method: 'GET',
        rawRequestTarget: '/v1/models',
        rawBody: Buffer.alloc(0),
        headers: hNew,
        protocol: 'https',
        requireHttps: true,
        keyRing: ring,
        replayStore: db,
        maxSkewSeconds: 60,
        replayRetentionSeconds: 240,
      })
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', statusCode: 503 });

    // HTTP rejected when requireHttps=true
    db.failNextNonce = false;
    await expect(
      verifyS2sRequest({
        method: 'GET',
        rawRequestTarget: '/v1/models',
        rawBody: Buffer.alloc(0),
        headers: hNew,
        protocol: 'http',
        requireHttps: true,
        keyRing: ring,
        replayStore: db,
        maxSkewSeconds: 60,
        replayRetentionSeconds: 240,
      })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('preserves exact raw HTTP/1.1 wire bytes in Fastify without browser CSRF and enforces split permissions', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cws-p3-app-'));
    tmpDirs.push(tmp);
    const kpPath = path.join(tmp, 'k1.json');
    await fs.writeFile(kpPath, JSON.stringify(generateLocalKeypairRecord('local-k1', 1)), {
      mode: 0o600,
    });
    const secret = crypto.randomBytes(32);
    const db = createInMemoryOperationalDb();
    const vecDb = createInMemoryVectorDb();
    const app = await buildAiApp({
      installationId: 'inst_01',
      enabledProviders: ['openai', 'anthropic'],
      defaultProvider: 'openai',
      maxUploadBytes: 1024 * 1024,
      allowAppKeyFallback: false,
      appProviderKeys: {},
      requireHttps: false,
      s2sKeyRing: new S2sKeyRing(
        makeKeyRingJson([{ keyId: 'k1', keyVersion: 1, secret, status: 'active' }])
      ),
      s2sMaxSkewSeconds: 60,
      s2sReplayRetentionSeconds: 240,
      operationalDb: db,
      vectorDb: vecDb,
      storage: new LocalDocumentStorage(path.join(tmp, 'storage')),
      keyProvider: new LocalFileMlKemKeyProvider({
        keyFiles: [kpPath],
        activeKeyId: 'local-k1',
        activeKeyVersion: 1,
        isProduction: false,
      }),
      byokCache: new ByokCredentialCache({ ttlSeconds: 60, maxEntries: 500 }),
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
    });

    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(address).port);

    const rawHttpRequest = (
      method: string,
      rawPath: string,
      headers: Record<string, string>,
      body = ''
    ) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            method,
            path: rawPath,
            headers: {
              ...headers,
              ...(body
                ? {
                    'content-type': 'application/json',
                    'content-length': String(Buffer.byteLength(body)),
                  }
                : {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
            );
          }
        );
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      });

    try {
      // 1. Live probe works without S2S
      const live = await rawHttpRequest('GET', '/v1/health/live', {});
      expect(live.status).toBe(200);

      // 2. Ordinary encoded dot (/file%2ejson) preserved verbatim over wire & accepted
      const dotTarget = '/v1/documents/file%2ejson';
      expect(validateRawRequestTarget(dotTarget).valid).toBe(true);
      const dotRes = await rawHttpRequest(
        'GET',
        dotTarget,
        signS2sHeaders({
          keyId: 'k1',
          keyVersion: 1,
          secret,
          method: 'GET',
          rawRequestTarget: dotTarget,
          rawBody: '',
          permissions: [],
        })
      );
      expect(dotRes.status).toBe(404); // authenticated & passed target validation!

      // 3. Mixed-case encoded dot segment rejected without normalizing
      const badTarget = '/v1/%2e%2E/secrets';
      const badRes = await rawHttpRequest('GET', badTarget, {});
      expect(badRes.status).toBe(400);
      expect(JSON.parse(badRes.body).error.code).toBe('INVALID_REQUEST_TARGET');

      // 4. GET /v1/credentials requires ai.credentials.manage (NO browser CSRF needed!)
      const noPerm = await rawHttpRequest(
        'GET',
        '/v1/credentials',
        signS2sHeaders({
          keyId: 'k1',
          keyVersion: 1,
          secret,
          method: 'GET',
          rawRequestTarget: '/v1/credentials',
          rawBody: '',
          permissions: [AI_PERMISSIONS.DATA_DELETE],
        })
      );
      expect(noPerm.status).toBe(403);

      // 5. PUT -> GET -> DELETE (tombstone) succeeds with ai.credentials.manage and never returns plaintext
      const putBody = JSON.stringify({ apiKey: 'sk-super-secret-value-1234' });
      const putRes = await rawHttpRequest(
        'PUT',
        '/v1/credentials/openai',
        signS2sHeaders({
          keyId: 'k1',
          keyVersion: 1,
          secret,
          method: 'PUT',
          rawRequestTarget: '/v1/credentials/openai',
          rawBody: putBody,
          permissions: [AI_PERMISSIONS.CREDENTIALS_MANAGE],
        }),
        putBody
      );
      expect(putRes.status).toBe(200);
      expect(putRes.body).not.toContain('sk-super-secret');
      expect(JSON.parse(putRes.body).credentialVersion).toBe(1);

      const delRes = await rawHttpRequest(
        'DELETE',
        '/v1/credentials/openai',
        signS2sHeaders({
          keyId: 'k1',
          keyVersion: 1,
          secret,
          method: 'DELETE',
          rawRequestTarget: '/v1/credentials/openai',
          rawBody: '',
          permissions: [AI_PERMISSIONS.CREDENTIALS_MANAGE],
        })
      );
      expect(delRes.status).toBe(200);
      expect(JSON.parse(delRes.body).status).toBe('deleted');
      expect(JSON.parse(delRes.body).credentialVersion).toBe(2);

      // 6. DELETE /v1/workspaces/:id/data requires ai.data.delete separately from ai.credentials.manage
      const purgeDenied = await rawHttpRequest(
        'DELETE',
        '/v1/workspaces/ws_user_usr_alice/data',
        signS2sHeaders({
          keyId: 'k1',
          keyVersion: 1,
          secret,
          method: 'DELETE',
          rawRequestTarget: '/v1/workspaces/ws_user_usr_alice/data',
          rawBody: '',
          permissions: [AI_PERMISSIONS.CREDENTIALS_MANAGE],
        })
      );
      expect(purgeDenied.status).toBe(403);

      const purgeAllowed = await rawHttpRequest(
        'DELETE',
        '/v1/workspaces/ws_user_usr_alice/data',
        signS2sHeaders({
          keyId: 'k1',
          keyVersion: 1,
          secret,
          method: 'DELETE',
          rawRequestTarget: '/v1/workspaces/ws_user_usr_alice/data',
          rawBody: '',
          permissions: [AI_PERMISSIONS.DATA_DELETE],
        })
      );
      expect(purgeAllowed.status).toBe(202);
    } finally {
      await app.close();
    }
  });

  it('handles outbox outage recovery, idempotent step checkpoints, ambiguous outcomes, and secret rejection', async () => {
    expect(() => assertNoSecretsInJobPayload({ apiKey: 'sk-leak' })).toThrow(/Forbidden secret/);
    expect(() =>
      createBullMqRedisConnection({
        aiRedisUrl: 'redis://127.0.0.1:6380',
        bullmqPrefix: 'cws-ai-bull',
        keyPrefix: 'bad:',
      })
    ).toThrow(/keyPrefix is incompatible/);

    const db = createInMemoryOperationalDb();
    await db.createJobWithOutbox({
      jobId: 'job_1',
      outboxId: 'obx_1',
      workspaceId: 'ws_1',
      kind: 'document.ingest',
      queueName: 'ai-jobs',
      idempotencyKey: 'idem_1',
      payloadRef: { workspaceId: 'ws_1', documentId: 'doc_1' },
      maxAttempts: 5,
    });

    // Queue down (OOM) -> stays pending with backoff
    const downTick = await runOutboxDispatchTick({
      operationalDb: db,
      publisher: {
        async publish() {
          throw new Error('OOM command not allowed when used memory > maxmemory');
        },
      },
      baseBackoffMs: 1,
    });
    expect(downTick.failed).toBe(1);
    expect(db.outbox.get('obx_1')?.lastErrorCode).toBe('REDIS_OOM');

    // Queue recovers -> publishes with stable jobId
    await new Promise((r) => setTimeout(r, 5));
    const published: string[] = [];
    const upTick = await runOutboxDispatchTick({
      operationalDb: db,
      publisher: {
        async publish(input) {
          published.push(input.jobId);
        },
      },
    });
    expect(upTick.dispatched).toBe(1);
    expect(published).toEqual(['job_1']);

    // Idempotent step runner skips already succeeded steps & halts on failed_ambiguous
    let sideEffects = 0;
    await runIdempotentStep({
      operationalDb: db,
      jobId: 'job_1',
      stepKey: 'chunk',
      execute: async () => {
        sideEffects += 1;
        return { count: 3 };
      },
    });
    const replay = await runIdempotentStep({
      operationalDb: db,
      jobId: 'job_1',
      stepKey: 'chunk',
      execute: async () => {
        sideEffects += 1;
        return { count: 3 };
      },
    });
    expect(replay.skipped).toBe(true);
    expect(sideEffects).toBe(1);

    await expect(
      runIdempotentStep({
        operationalDb: db,
        jobId: 'job_1',
        stepKey: 'embed_call',
        isAmbiguousError: () => true,
        execute: async () => {
          throw new Error('socket hang up after send');
        },
      })
    ).rejects.toBeInstanceOf(AmbiguousStepOutcomeError);
    await expect(
      runIdempotentStep({
        operationalDb: db,
        jobId: 'job_1',
        stepKey: 'embed_call',
        execute: async () => ({ ok: true }),
      })
    ).rejects.toBeInstanceOf(AmbiguousStepOutcomeError);
  });

  it('enforces provider capabilities, model discovery pagination, chunking, and storage traversal protection', async () => {
    expect(() => assertProviderCapability('anthropic', 'embeddings')).toThrow(/does not support/);
    expect(() =>
      validateUploadMetadata({
        mimeType: 'application/x-msdownload',
        sizeBytes: 10,
        maxUploadBytes: 100,
      })
    ).toThrow();

    const chunks = chunkDocumentText({
      workspaceId: 'ws_1',
      documentId: 'doc_1',
      text: 'A'.repeat(2500),
      chunkSizeChars: 1000,
      overlapChars: 200,
    });
    expect(chunks.length).toBeGreaterThanOrEqual(3);

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cws-p3-stor-'));
    tmpDirs.push(tmp);
    const storage = new LocalDocumentStorage(tmp);
    await expect(storage.putObject('ws_1', 'ws_1/../escape', Buffer.from('bad'))).rejects.toThrow();
    await expect(storage.putObject('ws_1', 'ws_2/file', Buffer.from('bad'))).rejects.toThrow();

    // Anthropic cursor pagination test
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { id: 'claude-a', display_name: 'Claude A', created_at: '2026-01-01T00:00:00Z' },
            ],
            has_more: true,
            last_id: 'claude-a',
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { id: 'claude-b', display_name: 'Claude B', created_at: '2026-02-01T00:00:00Z' },
            ],
            has_more: false,
            last_id: 'claude-b',
          }),
          { status: 200 }
        )
      );
    const models = await discoverProviderModels({
      workspaceId: 'ws_1',
      provider: 'anthropic',
      apiKey: 'sk-test',
      credentialSource: 'byok',
      credentialVersion: 3,
      fetchImpl: fetchMock,
    });
    expect(models.map((m) => m.id)).toEqual(['claude-a', 'claude-b']);
  });
});
