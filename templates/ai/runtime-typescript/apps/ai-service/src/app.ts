import crypto from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AI_PERMISSIONS,
  type AiModelCapability,
  type AiProviderId,
  type ProviderCredentialSummary,
  validateRawRequestTarget,
} from '{{PROJECT_SCOPE}}/ai-contracts';
import {
  type ByokCredentialCache,
  type MlKemKeyProvider,
  decryptCredentialEnvelope,
  encryptCredentialEnvelope,
  resolveByokOrAppKey,
} from './crypto/index.js';
import type { OperationalDb, VectorDb } from './db/ports.js';
import { assertNoSecretsInJobPayload } from './jobs/types.js';
import { buildCredentialProbeConfig, keyHintFromApiKey } from './lifecycle/service.js';
import { logJson } from './observability/logger.js';
import { assertProviderCapability, assertProviderEnabled } from './providers/catalog.js';
import {
  type RedisCacheLike,
  discoverProviderModels,
} from './providers/model-discovery.js';
import { retrieveWorkspaceContext } from './rag/retriever.js';
import { AiServiceError, mapErrorToEnvelope } from './security/errors.js';
import type { S2sKeyRing } from './security/s2s-keyring.js';
import {
  type AuthenticatedS2sContext,
  requirePermission,
  requireWorkspaceRole,
  verifyS2sRequest,
} from './security/s2s-verifier.js';
import type { DocumentStoragePort } from './storage/local-fs.js';
import { validateUploadMetadata } from './ingestion/chunker.js';

const ProviderSchema = z.enum(['openai', 'anthropic', 'google-gemini']);
const CapabilitySchema = z.enum([
  'chat',
  'streaming',
  'embeddings',
  'vision',
  'tool_use',
  'reasoning',
]);

export interface AiAppDeps {
  installationId: string;
  enabledProviders: readonly AiProviderId[];
  defaultProvider: AiProviderId;
  maxUploadBytes: number;
  allowAppKeyFallback: boolean;
  appProviderKeys: Partial<Record<AiProviderId, string>>;
  requireHttps: boolean;
  s2sKeyRing: S2sKeyRing;
  s2sMaxSkewSeconds: number;
  s2sReplayRetentionSeconds: number;
  operationalDb: OperationalDb;
  vectorDb: VectorDb;
  storage: DocumentStoragePort;
  keyProvider: MlKemKeyProvider;
  byokCache: ByokCredentialCache;
  modelCache?: RedisCacheLike;
  checkRedisHealth?: () => Promise<void>;
  onCredentialChanged?: (event: {
    workspaceId: string;
    provider: AiProviderId;
    credentialVersion: number;
  }) => Promise<void>;
  onChatCompletion?: (params: {
    ctx: AuthenticatedS2sContext;
    provider: AiProviderId;
    model: string;
    apiKey: string;
    credentialSource: 'byok' | 'app';
    messages: Array<{ role: string; content: string }>;
    signal: AbortSignal;
  }) => Promise<{ content: string; inputTokens?: number; outputTokens?: number }>;
  onEmbed?: (params: {
    ctx: AuthenticatedS2sContext;
    provider: AiProviderId;
    model: string;
    apiKey: string;
    texts: string[];
  }) => Promise<number[][]>;
  fetchImpl?: typeof fetch;
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBodyBytes?: Buffer;
    s2sAuth?: AuthenticatedS2sContext;
  }
}

function toCredentialSummary(
  row: Awaited<ReturnType<OperationalDb['listCredentialRows']>>[number]
): ProviderCredentialSummary {
  return {
    provider: row.meta.provider as AiProviderId,
    source: row.meta.status === 'active' ? 'byok' : 'none',
    status: row.meta.status,
    credentialVersion: row.meta.credentialVersion,
    keyHint: row.keyHint,
    kemKeyId: row.kemKeyId,
    kemKeyVersion: row.meta.kemKeyVersion > 0 ? row.meta.kemKeyVersion : null,
    validatedAt: row.validatedAt ? row.validatedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

export async function buildAiApp(deps: AiAppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: deps.maxUploadBytes + 1024 * 1024 });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: false }); // Internal S2S only; browser never calls AI service directly.

  // Capture exact raw body bytes for cws-s2s-v1 SHA-256 verification before JSON parsing.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    req.rawBodyBytes = rawBuf;
    if (rawBuf.byteLength === 0) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(rawBuf.toString('utf8')));
    } catch {
      done(new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid JSON payload.'));
    }
  });

  app.setErrorHandler((err, req, reply) => {
    const requestId =
      req.s2sAuth?.requestId ??
      (typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : 'unknown');
    const mapped = mapErrorToEnvelope(err, requestId);
    logJson(mapped.statusCode >= 500 ? 'error' : 'warn', 'request_error', {
      requestId,
      code: mapped.body.error.code,
      statusCode: mapped.statusCode,
    });
    void reply.status(mapped.statusCode).send(mapped.body);
  });

  // Reject malformed/dot-segment raw request targets BEFORE Fastify routing or normalization.
  app.addHook('onRequest', async (req) => {
    const rawTarget = req.raw.url ?? '';
    const check = validateRawRequestTarget(rawTarget);
    if (!check.valid) {
      throw new AiServiceError(
        400,
        'INVALID_REQUEST_TARGET',
        `Invalid request target: ${check.reason}`
      );
    }
  });

  // Authenticate all /v1/* routes except /v1/health/live via cws-s2s-v1 (NO browser CSRF checks).
  app.addHook('preHandler', async (req) => {
    const rawTarget = req.raw.url ?? '';
    if (rawTarget === '/v1/health/live' && req.method === 'GET') {
      return;
    }
    if (!rawTarget.startsWith('/v1/')) {
      return;
    }
    const rawBody = req.rawBodyBytes ?? Buffer.alloc(0);
    // Trust X-Forwarded-Proto only when explicitly enabled behind a trusted TLS terminator.
    const protocol = req.protocol ?? 'http';

    req.s2sAuth = await verifyS2sRequest({
      method: req.method,
      rawRequestTarget: rawTarget,
      rawBody,
      headers: req.headers,
      protocol,
      requireHttps: deps.requireHttps,
      keyRing: deps.s2sKeyRing,
      replayStore: deps.operationalDb,
      maxSkewSeconds: deps.s2sMaxSkewSeconds,
      replayRetentionSeconds: deps.s2sReplayRetentionSeconds,
    });
  });

  const resolveKeyForCall = async (workspaceId: string, provider: AiProviderId) => {
    assertProviderEnabled(provider, deps.enabledProviders);
    return resolveByokOrAppKey({
      workspaceId,
      provider,
      allowAppKeyFallback: deps.allowAppKeyFallback,
      appEnvKey: deps.appProviderKeys[provider],
      cache: deps.byokCache,
      fetchAuthoritativeMeta: () =>
        deps.operationalDb.getAuthoritativeCredentialMeta(workspaceId, provider),
      decryptCurrent: async () => {
        const row = await deps.operationalDb.getCredentialRow(workspaceId, provider);
        if (!row?.envelope) {
          throw new AiServiceError(500, 'BYOK_DECRYPTION_FAILED', 'Missing encrypted envelope.');
        }
        return decryptCredentialEnvelope(row.envelope, deps.keyProvider);
      },
    });
  };

  // --- Health ---
  app.get('/v1/health/live', async () => ({ status: 'alive' }));

  app.get('/v1/health/ready', async (_req, reply) => {
    const checks: Record<string, 'up' | 'down'> = {};
    try {
      await deps.operationalDb.healthCheck();
      checks.operationalDb = 'up';
    } catch {
      checks.operationalDb = 'down';
    }
    try {
      await deps.vectorDb.healthCheck();
      checks.vectorDb = 'up';
    } catch {
      checks.vectorDb = 'down';
    }
    try {
      await deps.keyProvider.healthCheck();
      checks.keyProvider = 'up';
    } catch {
      checks.keyProvider = 'down';
    }
    if (deps.checkRedisHealth) {
      try {
        await deps.checkRedisHealth();
        checks.aiRedis = 'up';
      } catch {
        checks.aiRedis = 'down';
      }
    }
    const healthy = Object.values(checks).every((s) => s === 'up');
    const outboxLag =
      checks.operationalDb === 'up' ? await deps.operationalDb.getOutboxLagCount() : null;
    void reply.status(healthy ? 200 : 503).send({
      status: healthy ? 'ready' : 'degraded',
      checks,
      outboxLag,
    });
  });

  // --- Runtime Model Settings ---
  app.get('/v1/settings/models', async (req) => {
    const ctx = req.s2sAuth!;
    const existing = await deps.operationalDb.getModelSettings(ctx.workspaceId);
    if (existing) return existing;
    return {
      workspaceId: ctx.workspaceId,
      defaultProvider: deps.defaultProvider,
      defaultChatModel: null,
      embeddingProvider: null,
      embeddingModel: null,
      embeddingDimensions: null,
      activeVectorIndexId: null,
      featureOverrides: {},
      updatedByUserId: null,
    };
  });

  app.put('/v1/settings/models', async (req) => {
    const ctx = req.s2sAuth!;
    requireWorkspaceRole(ctx, 'WORKSPACE_ADMIN');
    const schema = z.object({
      defaultProvider: ProviderSchema,
      defaultChatModel: z.string().min(1).nullable().optional(),
      embeddingProvider: ProviderSchema.nullable().optional(),
      embeddingModel: z.string().min(1).nullable().optional(),
      embeddingDimensions: z.number().int().min(1).max(8192).nullable().optional(),
      activeVectorIndexId: z.string().min(1).nullable().optional(),
      featureOverrides: z
        .record(z.string(), z.object({ provider: ProviderSchema, model: z.string().min(1) }))
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid model settings payload.');
    }
    assertProviderEnabled(parsed.data.defaultProvider, deps.enabledProviders);
    if (parsed.data.embeddingProvider) {
      assertProviderEnabled(parsed.data.embeddingProvider, deps.enabledProviders);
      assertProviderCapability(parsed.data.embeddingProvider, 'embeddings');
    }
    return deps.operationalDb.upsertModelSettings({
      workspaceId: ctx.workspaceId,
      defaultProvider: parsed.data.defaultProvider,
      defaultChatModel: parsed.data.defaultChatModel ?? null,
      embeddingProvider: parsed.data.embeddingProvider ?? null,
      embeddingModel: parsed.data.embeddingModel ?? null,
      embeddingDimensions: parsed.data.embeddingDimensions ?? null,
      activeVectorIndexId: parsed.data.activeVectorIndexId ?? null,
      featureOverrides: parsed.data.featureOverrides ?? {},
      updatedByUserId: ctx.userId,
    });
  });

  // --- Dynamic Model Discovery ---
  app.get('/v1/models', async (req) => {
    const ctx = req.s2sAuth!;
    const q = (req.query ?? {}) as Record<string, unknown>;
    const provider =
      typeof q.provider === 'string' && q.provider.length > 0
        ? ProviderSchema.parse(q.provider)
        : undefined;
    const capability =
      typeof q.capability === 'string' && q.capability.length > 0
        ? (CapabilitySchema.parse(q.capability) as AiModelCapability)
        : undefined;
    const refresh = q.refresh === 'true' || q.refresh === true;
    const targets = provider ? [provider] : [...deps.enabledProviders];

    const results = [];
    for (const p of targets) {
      assertProviderEnabled(p, deps.enabledProviders);
      const resolved = await resolveKeyForCall(ctx.workspaceId, p);
      const list = await discoverProviderModels({
        workspaceId: ctx.workspaceId,
        provider: p,
        apiKey: resolved.apiKey,
        credentialSource: resolved.source,
        credentialVersion: resolved.credentialVersion,
        capability,
        refresh,
        cache: deps.modelCache,
        fetchImpl: deps.fetchImpl,
      });
      results.push(...list);
    }
    return { models: results };
  });

  // --- Chat & SSE Streaming ---
  app.post('/v1/chat/completions', async (req) => {
    const ctx = req.s2sAuth!;
    const schema = z.object({
      provider: ProviderSchema.optional(),
      model: z.string().min(1),
      messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid chat completion payload.');
    }
    const provider = parsed.data.provider ?? deps.defaultProvider;
    assertProviderCapability(provider, 'chat');
    const resolved = await resolveKeyForCall(ctx.workspaceId, provider);
    if (!deps.onChatCompletion) {
      throw new AiServiceError(503, 'SERVICE_UNAVAILABLE', 'Chat adapter not configured.', false);
    }
    const controller = new AbortController();
    const start = Date.now();
    const out = await deps.onChatCompletion({
      ctx,
      provider,
      model: parsed.data.model,
      apiKey: resolved.apiKey,
      credentialSource: resolved.source,
      messages: parsed.data.messages,
      signal: controller.signal,
    });
    await deps.operationalDb.recordUsage({
      id: `usg_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      requestId: ctx.requestId,
      provider,
      model: parsed.data.model,
      operation: 'chat.completion',
      credentialSource: resolved.source,
      inputTokens: out.inputTokens ?? 0,
      outputTokens: out.outputTokens ?? 0,
      totalTokens: (out.inputTokens ?? 0) + (out.outputTokens ?? 0),
      latencyMs: Date.now() - start,
    });
    return out;
  });

  app.post('/v1/chat/stream', async (req, reply) => {
    const ctx = req.s2sAuth!;
    const schema = z.object({
      provider: ProviderSchema.optional(),
      model: z.string().min(1),
      messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid chat stream payload.');
    }
    const provider = parsed.data.provider ?? deps.defaultProvider;
    assertProviderCapability(provider, 'streaming');
    const resolved = await resolveKeyForCall(ctx.workspaceId, provider);

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const abort = new AbortController();
    req.raw.on('close', () => abort.abort());
    const heartbeat = setInterval(() => {
      if (!reply.raw.writableEnded) reply.raw.write(': heartbeat\n\n');
    }, 15_000);
    try {
      if (deps.onChatCompletion) {
        const out = await deps.onChatCompletion({
          ctx,
          provider,
          model: parsed.data.model,
          apiKey: resolved.apiKey,
          credentialSource: resolved.source,
          messages: parsed.data.messages,
          signal: abort.signal,
        });
        if (!abort.signal.aborted) {
          reply.raw.write(`event: delta\ndata: ${JSON.stringify({ content: out.content })}\n\n`);
          reply.raw.write(`event: done\ndata: ${JSON.stringify({ finished: true })}\n\n`);
        }
      } else {
        reply.raw.write(
          `event: error\ndata: ${JSON.stringify({ code: 'SERVICE_UNAVAILABLE' })}\n\n`
        );
      }
    } finally {
      clearInterval(heartbeat);
      reply.raw.end();
    }
  });

  // --- Vector Indexes ---
  app.get('/v1/vector-indexes', async () => ({ indexes: await deps.vectorDb.listIndexes() }));

  app.post('/v1/vector-indexes', async (req, reply) => {
    const ctx = req.s2sAuth!;
    requireWorkspaceRole(ctx, 'WORKSPACE_ADMIN');
    const schema = z.object({
      id: z.string().regex(/^[a-z0-9_]{1,48}$/),
      indexVersion: z.number().int().min(1),
      embeddingProvider: ProviderSchema,
      embeddingModel: z.string().min(1),
      dimensions: z.number().int().min(1).max(8192),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid vector index payload.');
    }
    assertProviderEnabled(parsed.data.embeddingProvider, deps.enabledProviders);
    assertProviderCapability(parsed.data.embeddingProvider, 'embeddings');
    const index = await deps.vectorDb.createIndex({ ...parsed.data, status: 'building' });
    const jobId = `job_${crypto.randomUUID()}`;
    const created = await deps.operationalDb.createJobWithOutbox({
      jobId,
      outboxId: `obx_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      kind: 'vector.reindex',
      queueName: 'ai-jobs',
      idempotencyKey: `reindex:${ctx.workspaceId}:${index.id}`,
      payloadRef: { workspaceId: ctx.workspaceId, indexId: index.id },
      maxAttempts: 10,
    });
    void reply.status(202).send({ jobId: created.job.id, status: 'queued' });
  });

  app.post('/v1/vector-indexes/:id/activate', async (req) => {
    const ctx = req.s2sAuth!;
    requireWorkspaceRole(ctx, 'WORKSPACE_ADMIN');
    const { id } = req.params as { id: string };
    return deps.vectorDb.activateIndex(id);
  });

  // --- Embeddings & RAG ---
  app.post('/v1/embeddings', async (req) => {
    const ctx = req.s2sAuth!;
    const schema = z.object({
      provider: ProviderSchema,
      model: z.string().min(1),
      texts: z.array(z.string()).min(1).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid embeddings payload.');
    }
    assertProviderCapability(parsed.data.provider, 'embeddings');
    const resolved = await resolveKeyForCall(ctx.workspaceId, parsed.data.provider);
    if (!deps.onEmbed) {
      throw new AiServiceError(503, 'SERVICE_UNAVAILABLE', 'Embeddings adapter not configured.');
    }
    const vectors = await deps.onEmbed({
      ctx,
      provider: parsed.data.provider,
      model: parsed.data.model,
      apiKey: resolved.apiKey,
      texts: parsed.data.texts,
    });
    return { embeddings: vectors };
  });

  app.post('/v1/rag/retrieve', async (req) => {
    const ctx = req.s2sAuth!;
    const schema = z.object({
      indexId: z.string().min(1),
      queryEmbedding: z.array(z.number()).min(1),
      topK: z.number().int().min(1).max(100).default(5),
      documentId: z.string().min(1).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid RAG retrieve payload.');
    }
    const matches = await retrieveWorkspaceContext({
      operationalDb: deps.operationalDb,
      vectorDb: deps.vectorDb,
      workspaceId: ctx.workspaceId,
      indexId: parsed.data.indexId,
      queryEmbedding: parsed.data.queryEmbedding,
      topK: parsed.data.topK,
      documentId: parsed.data.documentId,
    });
    return { matches };
  });

  // --- Documents & Lifecycle ---
  app.post('/v1/documents', async (req, reply) => {
    const ctx = req.s2sAuth!;
    const schema = z.object({
      title: z.string().min(1).max(256),
      mimeType: z.string().min(1),
      contentBase64: z.string().min(1),
      idempotencyKey: z.string().min(1).max(128).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid document upload payload.');
    }
    const rawContent = Buffer.from(parsed.data.contentBase64, 'base64');
    validateUploadMetadata({
      mimeType: parsed.data.mimeType,
      sizeBytes: rawContent.byteLength,
      maxUploadBytes: deps.maxUploadBytes,
    });
    const contentHash = crypto.createHash('sha256').update(rawContent).digest('hex');
    const docId = `doc_${contentHash.slice(0, 24)}`;
    const storageKey = `${ctx.workspaceId}/${docId}/original`;
    await deps.storage.putObject(ctx.workspaceId, storageKey, rawContent);
    await deps.operationalDb.createDocument({
      id: docId,
      workspaceId: ctx.workspaceId,
      title: parsed.data.title,
      mimeType: parsed.data.mimeType,
      sizeBytes: rawContent.byteLength,
      contentHash,
      storageKey,
      status: 'pending_ingestion',
    });
    const payloadRef = { workspaceId: ctx.workspaceId, documentId: docId };
    assertNoSecretsInJobPayload(payloadRef);
    const created = await deps.operationalDb.createJobWithOutbox({
      jobId: `job_${crypto.randomUUID()}`,
      outboxId: `obx_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      kind: 'document.ingest',
      queueName: 'ai-jobs',
      idempotencyKey: parsed.data.idempotencyKey ?? `doc-ingest:${contentHash}`,
      payloadRef,
      maxAttempts: 10,
    });
    void reply.status(202).send({ jobId: created.job.id, status: 'queued' });
  });

  app.get('/v1/documents/:id', async (req) => {
    const ctx = req.s2sAuth!;
    const { id } = req.params as { id: string };
    const doc = await deps.operationalDb.getDocument(ctx.workspaceId, id);
    if (!doc) throw new AiServiceError(404, 'NOT_FOUND', 'Document not found.');
    return doc;
  });

  app.delete('/v1/documents/:id', async (req, reply) => {
    const ctx = req.s2sAuth!;
    const { id } = req.params as { id: string };
    const created = await deps.operationalDb.createJobWithOutbox({
      jobId: `job_${crypto.randomUUID()}`,
      outboxId: `obx_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      kind: 'document.delete',
      queueName: 'ai-jobs',
      idempotencyKey: `doc-delete:${ctx.workspaceId}:${id}`,
      payloadRef: { workspaceId: ctx.workspaceId, documentId: id },
      maxAttempts: 10,
    });
    void reply.status(202).send({ jobId: created.job.id, status: 'queued' });
  });

  app.delete('/v1/workspaces/:id/data', async (req, reply) => {
    const ctx = req.s2sAuth!;
    requirePermission(ctx, AI_PERMISSIONS.DATA_DELETE);
    const { id } = req.params as { id: string };
    if (id !== ctx.workspaceId) {
      throw new AiServiceError(403, 'FORBIDDEN', 'Workspace ID mismatch.');
    }
    const created = await deps.operationalDb.createJobWithOutbox({
      jobId: `job_${crypto.randomUUID()}`,
      outboxId: `obx_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      kind: 'workspace.purge',
      queueName: 'ai-jobs',
      idempotencyKey: `ws-purge:${ctx.workspaceId}:${ctx.requestId}`,
      payloadRef: { workspaceId: ctx.workspaceId },
      maxAttempts: 10,
    });
    void reply.status(202).send({ jobId: created.job.id, status: 'queued' });
  });

  // --- Agents & Workflows (enqueued via transactional outbox) ---
  app.post('/v1/agents/runs', async (req, reply) => {
    const ctx = req.s2sAuth!;
    const created = await deps.operationalDb.createJobWithOutbox({
      jobId: `job_${crypto.randomUUID()}`,
      outboxId: `obx_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      kind: 'agent.run',
      queueName: 'ai-jobs',
      idempotencyKey: `agent:${ctx.workspaceId}:${ctx.requestId}`,
      payloadRef: { workspaceId: ctx.workspaceId, requestId: ctx.requestId },
      maxAttempts: 5,
    });
    void reply.status(202).send({ jobId: created.job.id, status: 'queued' });
  });

  app.post('/v1/workflows/runs', async (req, reply) => {
    const ctx = req.s2sAuth!;
    const created = await deps.operationalDb.createJobWithOutbox({
      jobId: `job_${crypto.randomUUID()}`,
      outboxId: `obx_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      kind: 'workflow.run',
      queueName: 'ai-jobs',
      idempotencyKey: `wf:${ctx.workspaceId}:${ctx.requestId}`,
      payloadRef: { workspaceId: ctx.workspaceId, requestId: ctx.requestId },
      maxAttempts: 5,
    });
    void reply.status(202).send({ jobId: created.job.id, status: 'queued' });
  });

  app.post('/v1/workflows/runs/:id/resume', async (req, reply) => {
    const ctx = req.s2sAuth!;
    const { id } = req.params as { id: string };
    const created = await deps.operationalDb.createJobWithOutbox({
      jobId: `job_${crypto.randomUUID()}`,
      outboxId: `obx_${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      kind: 'workflow.resume',
      queueName: 'ai-jobs',
      idempotencyKey: `wf-resume:${ctx.workspaceId}:${id}:${ctx.requestId}`,
      payloadRef: { workspaceId: ctx.workspaceId, runId: id },
      maxAttempts: 5,
    });
    void reply.status(202).send({ jobId: created.job.id, status: 'queued' });
  });

  // --- Authoritative Job Status ---
  app.get('/v1/jobs/:id', async (req) => {
    const ctx = req.s2sAuth!;
    const { id } = req.params as { id: string };
    const record = await deps.operationalDb.getJobWithDetails(ctx.workspaceId, id);
    if (!record) throw new AiServiceError(404, 'NOT_FOUND', 'Job not found.');
    return {
      jobId: record.job.id,
      status: record.job.status,
      outboxStatus: record.outbox?.status ?? 'pending',
      attempts: record.outbox?.attempts ?? 0,
      progress: record.job.progress,
      resultRef: record.job.resultRef,
      lastErrorSanitized: record.job.lastErrorSanitized,
      steps: record.steps.map((s) => ({
        stepKey: s.stepKey,
        status: s.status,
        attemptCount: s.attemptCount,
        externalIdempotencyKey: s.externalIdempotencyKey,
        outputRef: s.outputRef,
        lastErrorSanitized: s.lastErrorSanitized,
      })),
    };
  });

  // --- BYOK Credentials (ALL require ai.credentials.manage; never return key material) ---
  app.get('/v1/credentials', async (req) => {
    const ctx = req.s2sAuth!;
    requirePermission(ctx, AI_PERMISSIONS.CREDENTIALS_MANAGE);
    const rows = await deps.operationalDb.listCredentialRows(ctx.workspaceId);
    return rows.map(toCredentialSummary);
  });

  app.put('/v1/credentials/:provider', async (req) => {
    const ctx = req.s2sAuth!;
    requirePermission(ctx, AI_PERMISSIONS.CREDENTIALS_MANAGE);
    const provider = ProviderSchema.parse((req.params as { provider: string }).provider);
    assertProviderEnabled(provider, deps.enabledProviders);
    const parsed = z.object({ apiKey: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'apiKey is required.');
    }

    const existing = await deps.operationalDb.getCredentialRow(ctx.workspaceId, provider);
    const credentialId = existing?.meta.id ?? `cred_${crypto.randomUUID()}`;
    const envelope = await encryptCredentialEnvelope({
      plaintextApiKey: parsed.data.apiKey,
      installationId: deps.installationId,
      workspaceId: ctx.workspaceId,
      provider,
      credentialId,
      keyProvider: deps.keyProvider,
    });
    const saved = await deps.operationalDb.upsertCredentialEnvelope({
      envelope,
      keyHint: keyHintFromApiKey(parsed.data.apiKey),
      createdByUserId: ctx.userId,
      status: 'active',
    });
    deps.byokCache.invalidateProvider(ctx.workspaceId, provider);
    await deps.onCredentialChanged?.({
      workspaceId: ctx.workspaceId,
      provider,
      credentialVersion: saved.meta.credentialVersion,
    });
    return toCredentialSummary(saved);
  });

  app.post('/v1/credentials/:provider/test', async (req) => {
    const ctx = req.s2sAuth!;
    requirePermission(ctx, AI_PERMISSIONS.CREDENTIALS_MANAGE);
    const provider = ProviderSchema.parse((req.params as { provider: string }).provider);
    assertProviderEnabled(provider, deps.enabledProviders);
    const resolved = await resolveKeyForCall(ctx.workspaceId, provider);
    const probe = buildCredentialProbeConfig(provider);
    await discoverProviderModels({
      workspaceId: ctx.workspaceId,
      provider,
      apiKey: resolved.apiKey,
      credentialSource: resolved.source,
      credentialVersion: resolved.credentialVersion,
      refresh: true,
      fetchImpl: deps.fetchImpl,
    });
    return {
      ok: true,
      provider: probe.provider,
      source: resolved.source,
      credentialVersion: resolved.credentialVersion,
    };
  });

  app.delete('/v1/credentials/:provider', async (req) => {
    const ctx = req.s2sAuth!;
    requirePermission(ctx, AI_PERMISSIONS.CREDENTIALS_MANAGE);
    const provider = ProviderSchema.parse((req.params as { provider: string }).provider);
    const updated = await deps.operationalDb.tombstoneCredential(
      ctx.workspaceId,
      provider,
      'deleted'
    );
    if (!updated) {
      throw new AiServiceError(404, 'NOT_FOUND', `No BYOK credential found for "${provider}".`);
    }
    deps.byokCache.invalidateProvider(ctx.workspaceId, provider);
    await deps.onCredentialChanged?.({
      workspaceId: ctx.workspaceId,
      provider,
      credentialVersion: updated.meta.credentialVersion,
    });
    return toCredentialSummary(updated);
  });

  return app;
}
