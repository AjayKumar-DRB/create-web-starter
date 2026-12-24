import { Pool } from 'pg';
import type { AiProviderId, ByokCredentialStatus, JobStatus } from '{{PROJECT_SCOPE}}/ai-contracts';
import { ENVELOPE_ALGORITHM_ID } from '../../crypto/index.js';
import type {
  ConversationRecord,
  CreateJobWithOutboxInput,
  DocumentChunkRecord,
  DocumentRecord,
  JobOutboxRecord,
  JobRecord,
  JobStepRecord,
  MessageRecord,
  ModelSettingsRecord,
  OperationalDb,
  StoredCredentialRow,
  UsageEventRecord,
} from '../ports.js';

function toStoredCredentialRow(row: Record<string, unknown>): StoredCredentialRow {
  const status = String(row.status) as ByokCredentialStatus;
  const hasEnvelope = status === 'active' && row.ciphertext instanceof Buffer;
  return {
    meta: {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      provider: String(row.provider),
      status,
      credentialVersion: Number(row.credential_version),
      kemKeyVersion: Number(row.kem_key_version ?? 0),
    },
    keyHint: typeof row.key_hint === 'string' ? row.key_hint : null,
    kemKeyId: typeof row.kem_key_id === 'string' ? row.kem_key_id : null,
    validatedAt: row.validated_at instanceof Date ? row.validated_at : null,
    revokedAt: row.revoked_at instanceof Date ? row.revoked_at : null,
    deletedAt: row.deleted_at instanceof Date ? row.deleted_at : null,
    envelope: hasEnvelope
      ? {
          installationId: String(row.installation_id),
          workspaceId: String(row.workspace_id),
          provider: String(row.provider),
          credentialId: String(row.id),
          credentialFormatVersion: Number(row.credential_format_version),
          wrapFormatVersion: Number(row.wrap_format_version),
          algorithm: ENVELOPE_ALGORITHM_ID,
          kemKeyId: String(row.kem_key_id),
          kemKeyVersion: Number(row.kem_key_version),
          ciphertext: new Uint8Array(row.ciphertext as Buffer),
          dataIv: new Uint8Array(row.data_iv as Buffer),
          dataAuthTag: new Uint8Array(row.data_auth_tag as Buffer),
          wrappedDek: new Uint8Array(row.wrapped_dek as Buffer),
          wrapIv: new Uint8Array(row.wrap_iv as Buffer),
          wrapAuthTag: new Uint8Array(row.wrap_auth_tag as Buffer),
          kemCiphertext: new Uint8Array(row.kem_ciphertext as Buffer),
        }
      : null,
  };
}

function toJobRecord(row: Record<string, unknown>): JobRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    kind: String(row.kind),
    idempotencyKey: String(row.idempotency_key),
    status: String(row.status) as JobStatus,
    outboxConfirmed: Boolean(row.outbox_confirmed),
    progress: typeof row.progress === 'number' ? row.progress : null,
    resultRef: (row.result_ref as Record<string, unknown> | null) ?? null,
    lastErrorSanitized:
      typeof row.last_error_sanitized === 'string' ? row.last_error_sanitized : null,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
    completedAt: row.completed_at instanceof Date ? row.completed_at : null,
  };
}

function toOutboxRecord(row: Record<string, unknown>): JobOutboxRecord {
  return {
    id: String(row.id),
    jobId: String(row.job_id),
    workspaceId: String(row.workspace_id),
    queueName: String(row.queue_name),
    jobType: String(row.job_type),
    idempotencyKey: String(row.idempotency_key),
    payloadJson: (row.payload_json as Record<string, unknown>) ?? {},
    status: String(row.status) as JobOutboxRecord['status'],
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    nextAttemptAt: row.next_attempt_at as Date,
    leaseToken: typeof row.lease_token === 'string' ? row.lease_token : null,
    leaseExpiresAt: row.lease_expires_at instanceof Date ? row.lease_expires_at : null,
    lastErrorCode: typeof row.last_error_code === 'string' ? row.last_error_code : null,
    lastErrorSanitized:
      typeof row.last_error_sanitized === 'string' ? row.last_error_sanitized : null,
    dispatchedAt: row.dispatched_at instanceof Date ? row.dispatched_at : null,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

export class PostgresOperationalDb implements OperationalDb {
  public readonly kind = 'postgres' as const;
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, connectionTimeoutMillis: 3000 });
  }

  async healthCheck(): Promise<void> {
    await this.pool.query('SELECT 1 FROM ai_op.__ai_op_migrations LIMIT 1');
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async registerNonce(input: {
    keyId: string;
    keyVersion: number;
    nonce: string;
    requestId: string;
    acceptedAt: Date;
    expiresAt: Date;
  }): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO ai_op.s2s_replay_nonces
         (key_id, key_version, nonce, request_id, accepted_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (key_id, key_version, nonce) DO NOTHING
       RETURNING 1`,
      [
        input.keyId,
        input.keyVersion,
        input.nonce,
        input.requestId,
        input.acceptedAt,
        input.expiresAt,
      ]
    );
    return (res.rowCount ?? 0) === 1;
  }

  async getAuthoritativeCredentialMeta(workspaceId: string, provider: AiProviderId) {
    const res = await this.pool.query(
      `SELECT id, workspace_id, provider, status, credential_version, kem_key_version
       FROM ai_op.provider_credentials
       WHERE workspace_id = $1 AND provider = $2`,
      [workspaceId, provider]
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      provider: String(row.provider),
      status: String(row.status) as ByokCredentialStatus,
      credentialVersion: Number(row.credential_version),
      kemKeyVersion: Number(row.kem_key_version ?? 0),
    };
  }

  async getCredentialRow(workspaceId: string, provider: AiProviderId) {
    const res = await this.pool.query(
      `SELECT * FROM ai_op.provider_credentials WHERE workspace_id = $1 AND provider = $2`,
      [workspaceId, provider]
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    return row ? toStoredCredentialRow(row) : null;
  }

  async listCredentialRows(workspaceId: string) {
    const res = await this.pool.query(
      `SELECT * FROM ai_op.provider_credentials WHERE workspace_id = $1 ORDER BY provider ASC`,
      [workspaceId]
    );
    return res.rows.map((r) => toStoredCredentialRow(r as Record<string, unknown>));
  }

  async upsertCredentialEnvelope(params: {
    envelope: import('../../crypto/index.js').EncryptedCredentialEnvelope;
    keyHint: string;
    createdByUserId: string;
    status?: ByokCredentialStatus;
  }): Promise<StoredCredentialRow> {
    const e = params.envelope;
    const res = await this.pool.query(
      `INSERT INTO ai_op.provider_credentials (
         id, installation_id, workspace_id, provider, status, credential_version,
         key_hint, credential_format_version, ciphertext, data_iv, data_auth_tag,
         wrapped_dek, wrap_iv, wrap_auth_tag, kem_ciphertext, kem_key_id,
         kem_key_version, wrap_format_version, algorithm, created_by_user_id,
         validated_at, revoked_at, deleted_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5,1,
         $6,$7,$8,$9,$10,
         $11,$12,$13,$14,$15,
         $16,$17,$18,$19,
         NOW(), NULL, NULL, NOW()
       )
       ON CONFLICT (workspace_id, provider) DO UPDATE SET
         installation_id = EXCLUDED.installation_id,
         status = EXCLUDED.status,
         credential_version = ai_op.provider_credentials.credential_version + 1,
         key_hint = EXCLUDED.key_hint,
         credential_format_version = EXCLUDED.credential_format_version,
         ciphertext = EXCLUDED.ciphertext,
         data_iv = EXCLUDED.data_iv,
         data_auth_tag = EXCLUDED.data_auth_tag,
         wrapped_dek = EXCLUDED.wrapped_dek,
         wrap_iv = EXCLUDED.wrap_iv,
         wrap_auth_tag = EXCLUDED.wrap_auth_tag,
         kem_ciphertext = EXCLUDED.kem_ciphertext,
         kem_key_id = EXCLUDED.kem_key_id,
         kem_key_version = EXCLUDED.kem_key_version,
         wrap_format_version = EXCLUDED.wrap_format_version,
         algorithm = EXCLUDED.algorithm,
         validated_at = NOW(),
         revoked_at = NULL,
         deleted_at = NULL,
         updated_at = NOW()
       RETURNING *`,
      [
        e.credentialId,
        e.installationId,
        e.workspaceId,
        e.provider,
        params.status ?? 'active',
        params.keyHint,
        e.credentialFormatVersion,
        Buffer.from(e.ciphertext),
        Buffer.from(e.dataIv),
        Buffer.from(e.dataAuthTag),
        Buffer.from(e.wrappedDek),
        Buffer.from(e.wrapIv),
        Buffer.from(e.wrapAuthTag),
        Buffer.from(e.kemCiphertext),
        e.kemKeyId,
        e.kemKeyVersion,
        e.wrapFormatVersion,
        e.algorithm,
        params.createdByUserId,
      ]
    );
    return toStoredCredentialRow(res.rows[0] as Record<string, unknown>);
  }

  async tombstoneCredential(
    workspaceId: string,
    provider: AiProviderId,
    nextStatus: 'revoked' | 'invalid' | 'deleted'
  ): Promise<StoredCredentialRow | null> {
    const clearSecrets = nextStatus === 'deleted';
    const res = await this.pool.query(
      `UPDATE ai_op.provider_credentials
       SET status = $3,
           credential_version = credential_version + 1,
           key_hint = CASE WHEN $4 THEN NULL ELSE key_hint END,
           ciphertext = CASE WHEN $4 THEN NULL ELSE ciphertext END,
           data_iv = CASE WHEN $4 THEN NULL ELSE data_iv END,
           data_auth_tag = CASE WHEN $4 THEN NULL ELSE data_auth_tag END,
           wrapped_dek = CASE WHEN $4 THEN NULL ELSE wrapped_dek END,
           wrap_iv = CASE WHEN $4 THEN NULL ELSE wrap_iv END,
           wrap_auth_tag = CASE WHEN $4 THEN NULL ELSE wrap_auth_tag END,
           kem_ciphertext = CASE WHEN $4 THEN NULL ELSE kem_ciphertext END,
           revoked_at = CASE WHEN $3 = 'revoked' THEN NOW() ELSE revoked_at END,
           deleted_at = CASE WHEN $3 = 'deleted' THEN NOW() ELSE deleted_at END,
           updated_at = NOW()
       WHERE workspace_id = $1 AND provider = $2
       RETURNING *`,
      [workspaceId, provider, nextStatus, clearSecrets]
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    return row ? toStoredCredentialRow(row) : null;
  }

  async getModelSettings(workspaceId: string): Promise<ModelSettingsRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM ai_op.model_settings WHERE workspace_id = $1`,
      [workspaceId]
    );
    const r = res.rows[0] as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      workspaceId: String(r.workspace_id),
      defaultProvider: String(r.default_provider) as AiProviderId,
      defaultChatModel: typeof r.default_chat_model === 'string' ? r.default_chat_model : null,
      embeddingProvider:
        typeof r.embedding_provider === 'string' ? (r.embedding_provider as AiProviderId) : null,
      embeddingModel: typeof r.embedding_model === 'string' ? r.embedding_model : null,
      embeddingDimensions:
        typeof r.embedding_dimensions === 'number' ? r.embedding_dimensions : null,
      activeVectorIndexId:
        typeof r.active_vector_index_id === 'string' ? r.active_vector_index_id : null,
      featureOverrides:
        (r.feature_overrides as Record<string, { provider: AiProviderId; model: string }>) ?? {},
      updatedByUserId: typeof r.updated_by_user_id === 'string' ? r.updated_by_user_id : null,
      updatedAt: r.updated_at as Date,
    };
  }

  async upsertModelSettings(settings: Omit<ModelSettingsRecord, 'updatedAt'>) {
    const res = await this.pool.query(
      `INSERT INTO ai_op.model_settings (
         workspace_id, default_provider, default_chat_model, embedding_provider,
         embedding_model, embedding_dimensions, active_vector_index_id,
         feature_overrides, updated_by_user_id, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,NOW())
       ON CONFLICT (workspace_id) DO UPDATE SET
         default_provider = EXCLUDED.default_provider,
         default_chat_model = EXCLUDED.default_chat_model,
         embedding_provider = EXCLUDED.embedding_provider,
         embedding_model = EXCLUDED.embedding_model,
         embedding_dimensions = EXCLUDED.embedding_dimensions,
         active_vector_index_id = EXCLUDED.active_vector_index_id,
         feature_overrides = EXCLUDED.feature_overrides,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_at = NOW()
       RETURNING *`,
      [
        settings.workspaceId,
        settings.defaultProvider,
        settings.defaultChatModel,
        settings.embeddingProvider,
        settings.embeddingModel,
        settings.embeddingDimensions,
        settings.activeVectorIndexId,
        JSON.stringify(settings.featureOverrides),
        settings.updatedByUserId,
      ]
    );
    const r = res.rows[0] as Record<string, unknown>;
    return { ...settings, updatedAt: r.updated_at as Date };
  }

  async createJobWithOutbox(input: CreateJobWithOutboxInput) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const jobInsert = await client.query(
        `INSERT INTO ai_op.jobs (id, workspace_id, kind, idempotency_key, status, outbox_confirmed)
         VALUES ($1,$2,$3,$4,'queued',TRUE)
         ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
         RETURNING *`,
        [input.jobId, input.workspaceId, input.kind, input.idempotencyKey]
      );
      if ((jobInsert.rowCount ?? 0) === 0) {
        const existingJobRes = await client.query(
          `SELECT * FROM ai_op.jobs WHERE workspace_id = $1 AND idempotency_key = $2`,
          [input.workspaceId, input.idempotencyKey]
        );
        const existingJob = toJobRecord(existingJobRes.rows[0] as Record<string, unknown>);
        const existingOutboxRes = await client.query(
          `SELECT * FROM ai_op.job_outbox WHERE job_id = $1`,
          [existingJob.id]
        );
        await client.query('COMMIT');
        return {
          job: existingJob,
          outbox: toOutboxRecord(existingOutboxRes.rows[0] as Record<string, unknown>),
          deduplicated: true,
        };
      }

      const outboxInsert = await client.query(
        `INSERT INTO ai_op.job_outbox (
           id, job_id, workspace_id, queue_name, job_type, idempotency_key,
           payload_json, status, attempts, max_attempts, next_attempt_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'pending',0,$8,NOW())
         RETURNING *`,
        [
          input.outboxId,
          input.jobId,
          input.workspaceId,
          input.queueName,
          input.kind,
          input.idempotencyKey,
          JSON.stringify(input.payloadRef),
          input.maxAttempts,
        ]
      );
      await client.query('COMMIT');
      return {
        job: toJobRecord(jobInsert.rows[0] as Record<string, unknown>),
        outbox: toOutboxRecord(outboxInsert.rows[0] as Record<string, unknown>),
        deduplicated: false,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getJobWithDetails(workspaceId: string, jobId: string) {
    const jRes = await this.pool.query(
      `SELECT * FROM ai_op.jobs WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, jobId]
    );
    const jRow = jRes.rows[0] as Record<string, unknown> | undefined;
    if (!jRow) return null;

    const oRes = await this.pool.query(`SELECT * FROM ai_op.job_outbox WHERE job_id = $1`, [jobId]);
    const sRes = await this.pool.query(
      `SELECT * FROM ai_op.job_steps WHERE job_id = $1 ORDER BY step_key ASC`,
      [jobId]
    );
    return {
      job: toJobRecord(jRow),
      outbox: oRes.rows[0] ? toOutboxRecord(oRes.rows[0] as Record<string, unknown>) : null,
      steps: sRes.rows.map((r) => {
        const rec = r as Record<string, unknown>;
        return {
          jobId: String(rec.job_id),
          stepKey: String(rec.step_key),
          status: String(rec.status) as JobStepRecord['status'],
          externalIdempotencyKey:
            typeof rec.external_idempotency_key === 'string' ? rec.external_idempotency_key : null,
          attemptCount: Number(rec.attempt_count),
          outputRef: (rec.output_ref as Record<string, unknown> | null) ?? null,
          lastErrorSanitized:
            typeof rec.last_error_sanitized === 'string' ? rec.last_error_sanitized : null,
          updatedAt: rec.updated_at as Date,
        };
      }),
    };
  }

  async claimJobForWorker(jobId: string) {
    const res = await this.pool.query(
      `UPDATE ai_op.jobs
       SET status = 'running', updated_at = NOW()
       WHERE id = $1 AND status IN ('queued', 'failed')
       RETURNING id`,
      [jobId]
    );
    if ((res.rowCount ?? 0) === 1) return 'claimed';
    const check = await this.pool.query(`SELECT status FROM ai_op.jobs WHERE id = $1`, [jobId]);
    const row = check.rows[0] as { status?: string } | undefined;
    if (row?.status === 'completed') return 'already_completed';
    return 'busy_or_missing';
  }

  async updateJobStatus(params: {
    jobId: string;
    status: JobStatus;
    progress?: number | null;
    resultRef?: Record<string, unknown> | null;
    lastErrorSanitized?: string | null;
  }) {
    await this.pool.query(
      `UPDATE ai_op.jobs
       SET status = $2,
           progress = COALESCE($3, progress),
           result_ref = COALESCE($4::jsonb, result_ref),
           last_error_sanitized = $5,
           completed_at = CASE WHEN $2 IN ('completed', 'failed', 'cancelled') THEN NOW() ELSE completed_at END,
           updated_at = NOW()
       WHERE id = $1`,
      [
        params.jobId,
        params.status,
        params.progress ?? null,
        params.resultRef ? JSON.stringify(params.resultRef) : null,
        params.lastErrorSanitized ?? null,
      ]
    );
  }

  async claimPendingOutboxBatch(batchSize: number, leaseToken: string, leaseMs: number) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `WITH candidate AS (
           SELECT id FROM ai_op.job_outbox
           WHERE (status = 'pending' AND next_attempt_at <= NOW())
              OR (status = 'leased' AND lease_expires_at <= NOW())
           ORDER BY next_attempt_at ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE ai_op.job_outbox o
         SET status = 'leased',
             lease_token = $2,
             lease_expires_at = NOW() + ($3 * INTERVAL '1 millisecond'),
             updated_at = NOW()
         FROM candidate c
         WHERE o.id = c.id
         RETURNING o.*`,
        [batchSize, leaseToken, leaseMs]
      );
      await client.query('COMMIT');
      return res.rows.map((r) => toOutboxRecord(r as Record<string, unknown>));
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async markOutboxDispatched(outboxId: string, leaseToken: string) {
    await this.pool.query(
      `UPDATE ai_op.job_outbox
       SET status = 'dispatched', dispatched_at = NOW(), lease_token = NULL, lease_expires_at = NULL, updated_at = NOW()
       WHERE id = $1 AND lease_token = $2`,
      [outboxId, leaseToken]
    );
  }

  async markOutboxFailed(params: {
    outboxId: string;
    leaseToken: string;
    attempts: number;
    terminal: boolean;
    nextAttemptAt: Date;
    errorCode: string;
    errorSanitized: string;
  }) {
    await this.pool.query(
      `UPDATE ai_op.job_outbox
       SET status = $3,
           attempts = $4,
           next_attempt_at = $5,
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error_code = $6,
           last_error_sanitized = $7,
           updated_at = NOW()
       WHERE id = $1 AND lease_token = $2`,
      [
        params.outboxId,
        params.leaseToken,
        params.terminal ? 'failed_terminal' : 'pending',
        params.attempts,
        params.nextAttemptAt,
        params.errorCode,
        params.errorSanitized,
      ]
    );
  }

  async reconcileOrphanJobs() {
    // PostgreSQL commits jobs + job_outbox atomically inside a single transaction.
    return 0;
  }

  async getOutboxLagCount(): Promise<number> {
    const res = await this.pool.query(
      `SELECT COUNT(*)::int AS cnt FROM ai_op.job_outbox WHERE status IN ('pending', 'leased')`
    );
    return Number((res.rows[0] as { cnt: number }).cnt);
  }

  async getJobStep(jobId: string, stepKey: string): Promise<JobStepRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM ai_op.job_steps WHERE job_id = $1 AND step_key = $2`,
      [jobId, stepKey]
    );
    const r = res.rows[0] as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      jobId: String(r.job_id),
      stepKey: String(r.step_key),
      status: String(r.status) as JobStepRecord['status'],
      externalIdempotencyKey:
        typeof r.external_idempotency_key === 'string' ? r.external_idempotency_key : null,
      attemptCount: Number(r.attempt_count),
      outputRef: (r.output_ref as Record<string, unknown> | null) ?? null,
      lastErrorSanitized:
        typeof r.last_error_sanitized === 'string' ? r.last_error_sanitized : null,
      updatedAt: r.updated_at as Date,
    };
  }

  async upsertJobStep(step: Omit<JobStepRecord, 'updatedAt'>) {
    await this.pool.query(
      `INSERT INTO ai_op.job_steps (
         job_id, step_key, status, external_idempotency_key, attempt_count, output_ref, last_error_sanitized, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,NOW())
       ON CONFLICT (job_id, step_key) DO UPDATE SET
         status = EXCLUDED.status,
         external_idempotency_key = COALESCE(EXCLUDED.external_idempotency_key, ai_op.job_steps.external_idempotency_key),
         attempt_count = EXCLUDED.attempt_count,
         output_ref = COALESCE(EXCLUDED.output_ref, ai_op.job_steps.output_ref),
         last_error_sanitized = EXCLUDED.last_error_sanitized,
         updated_at = NOW()`,
      [
        step.jobId,
        step.stepKey,
        step.status,
        step.externalIdempotencyKey,
        step.attemptCount,
        step.outputRef ? JSON.stringify(step.outputRef) : null,
        step.lastErrorSanitized,
      ]
    );
  }

  async createDocument(doc: Omit<DocumentRecord, 'createdAt' | 'updatedAt'>) {
    const res = await this.pool.query(
      `INSERT INTO ai_op.documents (id, workspace_id, title, mime_type, size_bytes, content_hash, storage_key, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (workspace_id, content_hash) DO UPDATE SET updated_at = NOW()
       RETURNING *`,
      [
        doc.id,
        doc.workspaceId,
        doc.title,
        doc.mimeType,
        doc.sizeBytes,
        doc.contentHash,
        doc.storageKey,
        doc.status,
      ]
    );
    const r = res.rows[0] as Record<string, unknown>;
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      title: String(r.title),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      contentHash: String(r.content_hash),
      storageKey: String(r.storage_key),
      status: String(r.status),
      createdAt: r.created_at as Date,
      updatedAt: r.updated_at as Date,
    };
  }

  async getDocument(workspaceId: string, documentId: string): Promise<DocumentRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM ai_op.documents WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, documentId]
    );
    const r = res.rows[0] as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      title: String(r.title),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      contentHash: String(r.content_hash),
      storageKey: String(r.storage_key),
      status: String(r.status),
      createdAt: r.created_at as Date,
      updatedAt: r.updated_at as Date,
    };
  }

  async deleteDocumentCascade(workspaceId: string, documentId: string): Promise<string | null> {
    const res = await this.pool.query(
      `DELETE FROM ai_op.documents WHERE workspace_id = $1 AND id = $2 RETURNING storage_key`,
      [workspaceId, documentId]
    );
    const r = res.rows[0] as { storage_key?: string } | undefined;
    return r?.storage_key ?? null;
  }

  async saveDocumentChunks(chunks: DocumentChunkRecord[]) {
    for (const c of chunks) {
      await this.pool.query(
        `INSERT INTO ai_op.document_chunks (id, workspace_id, document_id, chunk_index, content, metadata)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (workspace_id, document_id, chunk_index) DO UPDATE SET
           content = EXCLUDED.content, metadata = EXCLUDED.metadata`,
        [c.id, c.workspaceId, c.documentId, c.chunkIndex, c.content, JSON.stringify(c.metadata)]
      );
    }
  }

  async listDocumentChunks(workspaceId: string, documentId?: string) {
    const res = documentId
      ? await this.pool.query(
          `SELECT * FROM ai_op.document_chunks WHERE workspace_id = $1 AND document_id = $2 ORDER BY chunk_index ASC`,
          [workspaceId, documentId]
        )
      : await this.pool.query(
          `SELECT * FROM ai_op.document_chunks WHERE workspace_id = $1 ORDER BY document_id ASC, chunk_index ASC`,
          [workspaceId]
        );
    return res.rows.map((r) => {
      const rec = r as Record<string, unknown>;
      return {
        id: String(rec.id),
        workspaceId: String(rec.workspace_id),
        documentId: String(rec.document_id),
        chunkIndex: Number(rec.chunk_index),
        content: String(rec.content),
        metadata: (rec.metadata as Record<string, unknown>) ?? {},
      };
    });
  }

  async ensureConversation(conv: Omit<ConversationRecord, 'createdAt' | 'updatedAt'>) {
    await this.pool.query(
      `INSERT INTO ai_op.conversations (id, workspace_id, user_id, title)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO NOTHING`,
      [conv.id, conv.workspaceId, conv.userId, conv.title]
    );
  }

  async appendMessage(msg: Omit<MessageRecord, 'createdAt'>) {
    const res = await this.pool.query(
      `INSERT INTO ai_op.messages (id, workspace_id, conversation_id, role, content, provider, model)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING created_at`,
      [msg.id, msg.workspaceId, msg.conversationId, msg.role, msg.content, msg.provider, msg.model]
    );
    return { ...msg, createdAt: (res.rows[0] as { created_at: Date }).created_at };
  }

  async listMessages(workspaceId: string, conversationId: string): Promise<MessageRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ai_op.messages WHERE workspace_id = $1 AND conversation_id = $2 ORDER BY created_at ASC`,
      [workspaceId, conversationId]
    );
    return res.rows.map((r) => {
      const rec = r as Record<string, unknown>;
      return {
        id: String(rec.id),
        workspaceId: String(rec.workspace_id),
        conversationId: String(rec.conversation_id),
        role: String(rec.role) as MessageRecord['role'],
        content: String(rec.content),
        provider: typeof rec.provider === 'string' ? rec.provider : null,
        model: typeof rec.model === 'string' ? rec.model : null,
        createdAt: rec.created_at as Date,
      };
    });
  }

  async recordUsage(event: Omit<UsageEventRecord, 'createdAt'>) {
    await this.pool.query(
      `INSERT INTO ai_op.usage_events (
         id, workspace_id, user_id, request_id, provider, model, operation,
         credential_source, input_tokens, output_tokens, total_tokens, latency_ms
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        event.id,
        event.workspaceId,
        event.userId,
        event.requestId,
        event.provider,
        event.model,
        event.operation,
        event.credentialSource,
        event.inputTokens,
        event.outputTokens,
        event.totalTokens,
        event.latencyMs,
      ]
    );
  }

  async purgeWorkspaceOperationalData(workspaceId: string): Promise<string[]> {
    const docs = await this.pool.query(
      `SELECT storage_key FROM ai_op.documents WHERE workspace_id = $1`,
      [workspaceId]
    );
    const storageKeys = docs.rows.map((r) => String((r as { storage_key: string }).storage_key));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM ai_op.documents WHERE workspace_id = $1`, [workspaceId]);
      await client.query(`DELETE FROM ai_op.conversations WHERE workspace_id = $1`, [workspaceId]);
      await client.query(`DELETE FROM ai_op.jobs WHERE workspace_id = $1`, [workspaceId]);
      await client.query(`DELETE FROM ai_op.model_settings WHERE workspace_id = $1`, [workspaceId]);
      await client.query(`DELETE FROM ai_op.usage_events WHERE workspace_id = $1`, [workspaceId]);
      // Tombstone BYOK credentials instead of silently reverting to app-owned keys
      await client.query(
        `UPDATE ai_op.provider_credentials
         SET status = 'deleted', credential_version = credential_version + 1,
             key_hint = NULL, ciphertext = NULL, data_iv = NULL, data_auth_tag = NULL,
             wrapped_dek = NULL, wrap_iv = NULL, wrap_auth_tag = NULL, kem_ciphertext = NULL,
             deleted_at = NOW(), updated_at = NOW()
         WHERE workspace_id = $1`,
        [workspaceId]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return storageKeys;
  }

  async cleanupExpiredRecords(now: Date) {
    const nonces = await this.pool.query(
      `DELETE FROM ai_op.s2s_replay_nonces WHERE expires_at < $1`,
      [now]
    );
    const outbox = await this.pool.query(
      `DELETE FROM ai_op.job_outbox
       WHERE (status = 'dispatched' AND dispatched_at < $1 - INTERVAL '7 days')
          OR (status = 'failed_terminal' AND updated_at < $1 - INTERVAL '30 days')`,
      [now]
    );
    const jobs = await this.pool.query(
      `DELETE FROM ai_op.jobs
       WHERE status IN ('completed', 'failed', 'cancelled') AND completed_at < $1 - INTERVAL '30 days'`,
      [now]
    );
    return {
      noncesDeleted: nonces.rowCount ?? 0,
      outboxDeleted: outbox.rowCount ?? 0,
      jobsDeleted: jobs.rowCount ?? 0,
    };
  }
}
