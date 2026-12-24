import { Binary, MongoClient, type Db } from 'mongodb';
import type { AiProviderId, ByokCredentialStatus } from '{{PROJECT_SCOPE}}/ai-contracts';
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

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function toStoredCredentialRow(doc: Record<string, unknown>): StoredCredentialRow {
  const status = String(doc.status) as ByokCredentialStatus;
  const binToU8 = (v: unknown): Uint8Array =>
    v instanceof Binary ? new Uint8Array(v.buffer) : new Uint8Array(v as ArrayBuffer);
  return {
    meta: {
      id: String(doc._id),
      workspaceId: String(doc.workspaceId),
      provider: String(doc.provider),
      status,
      credentialVersion: Number(doc.credentialVersion),
      kemKeyVersion: Number(doc.kemKeyVersion ?? 0),
    },
    keyHint: typeof doc.keyHint === 'string' ? doc.keyHint : null,
    kemKeyId: typeof doc.kemKeyId === 'string' ? doc.kemKeyId : null,
    validatedAt: doc.validatedAt instanceof Date ? doc.validatedAt : null,
    revokedAt: doc.revokedAt instanceof Date ? doc.revokedAt : null,
    deletedAt: doc.deletedAt instanceof Date ? doc.deletedAt : null,
    envelope:
      status === 'active' && doc.ciphertext
        ? {
            installationId: String(doc.installationId),
            workspaceId: String(doc.workspaceId),
            provider: String(doc.provider),
            credentialId: String(doc._id),
            credentialFormatVersion: Number(doc.credentialFormatVersion),
            wrapFormatVersion: Number(doc.wrapFormatVersion),
            algorithm: ENVELOPE_ALGORITHM_ID,
            kemKeyId: String(doc.kemKeyId),
            kemKeyVersion: Number(doc.kemKeyVersion),
            ciphertext: binToU8(doc.ciphertext),
            dataIv: binToU8(doc.dataIv),
            dataAuthTag: binToU8(doc.dataAuthTag),
            wrappedDek: binToU8(doc.wrappedDek),
            wrapIv: binToU8(doc.wrapIv),
            wrapAuthTag: binToU8(doc.wrapAuthTag),
            kemCiphertext: binToU8(doc.kemCiphertext),
          }
        : null,
  };
}

export class MongoOperationalDb implements OperationalDb {
  public readonly kind = 'mongodb' as const;
  private readonly client: MongoClient;
  private readonly db: Db;
  private supportsTransactions: boolean | null = null;

  constructor(connectionString: string, dbName?: string) {
    this.client = new MongoClient(connectionString);
    this.db = this.client.db(dbName);
  }

  private async hasReplicaSetTransactions(): Promise<boolean> {
    if (this.supportsTransactions !== null) return this.supportsTransactions;
    const hello = await this.db.admin().command({ hello: 1 });
    this.supportsTransactions = Boolean(hello.setName || hello.msg === 'isdbgrid');
    return this.supportsTransactions;
  }

  async healthCheck(): Promise<void> {
    await this.db.command({ ping: 1 });
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async registerNonce(input: {
    keyId: string;
    keyVersion: number;
    nonce: string;
    requestId: string;
    acceptedAt: Date;
    expiresAt: Date;
  }): Promise<boolean> {
    try {
      await this.db.collection('s2s_replay_nonces').insertOne({
        keyId: input.keyId,
        keyVersion: input.keyVersion,
        nonce: input.nonce,
        requestId: input.requestId,
        acceptedAt: input.acceptedAt,
        expiresAt: input.expiresAt,
      });
      return true;
    } catch (err) {
      if (isDuplicateKeyError(err)) return false;
      throw err;
    }
  }

  async getAuthoritativeCredentialMeta(workspaceId: string, provider: AiProviderId) {
    const doc = await this.db.collection('provider_credentials').findOne(
      { workspaceId, provider },
      {
        projection: {
          _id: 1,
          workspaceId: 1,
          provider: 1,
          status: 1,
          credentialVersion: 1,
          kemKeyVersion: 1,
        },
      }
    );
    if (!doc) return null;
    return {
      id: String(doc._id),
      workspaceId: String(doc.workspaceId),
      provider: String(doc.provider),
      status: String(doc.status) as ByokCredentialStatus,
      credentialVersion: Number(doc.credentialVersion),
      kemKeyVersion: Number(doc.kemKeyVersion ?? 0),
    };
  }

  async getCredentialRow(workspaceId: string, provider: AiProviderId) {
    const doc = await this.db.collection('provider_credentials').findOne({ workspaceId, provider });
    return doc ? toStoredCredentialRow(doc as Record<string, unknown>) : null;
  }

  async listCredentialRows(workspaceId: string) {
    const docs = await this.db
      .collection('provider_credentials')
      .find({ workspaceId })
      .sort({ provider: 1 })
      .toArray();
    return docs.map((d) => toStoredCredentialRow(d as Record<string, unknown>));
  }

  async upsertCredentialEnvelope(params: {
    envelope: import('../../crypto/index.js').EncryptedCredentialEnvelope;
    keyHint: string;
    createdByUserId: string;
    status?: ByokCredentialStatus;
  }): Promise<StoredCredentialRow> {
    const e = params.envelope;
    const now = new Date();
    const res = await this.db.collection('provider_credentials').findOneAndUpdate(
      { workspaceId: e.workspaceId, provider: e.provider },
      {
        $set: {
          installationId: e.installationId,
          status: params.status ?? 'active',
          keyHint: params.keyHint,
          credentialFormatVersion: e.credentialFormatVersion,
          ciphertext: new Binary(Buffer.from(e.ciphertext)),
          dataIv: new Binary(Buffer.from(e.dataIv)),
          dataAuthTag: new Binary(Buffer.from(e.dataAuthTag)),
          wrappedDek: new Binary(Buffer.from(e.wrappedDek)),
          wrapIv: new Binary(Buffer.from(e.wrapIv)),
          wrapAuthTag: new Binary(Buffer.from(e.wrapAuthTag)),
          kemCiphertext: new Binary(Buffer.from(e.kemCiphertext)),
          kemKeyId: e.kemKeyId,
          kemKeyVersion: e.kemKeyVersion,
          wrapFormatVersion: e.wrapFormatVersion,
          algorithm: e.algorithm,
          validatedAt: now,
          revokedAt: null,
          deletedAt: null,
          updatedAt: now,
        },
        $inc: { credentialVersion: 1 },
        $setOnInsert: {
          _id: e.credentialId as never,
          createdByUserId: params.createdByUserId,
          createdAt: now,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return toStoredCredentialRow(res as Record<string, unknown>);
  }

  async tombstoneCredential(
    workspaceId: string,
    provider: AiProviderId,
    nextStatus: 'revoked' | 'invalid' | 'deleted'
  ): Promise<StoredCredentialRow | null> {
    const now = new Date();
    const update: Record<string, unknown> = {
      $set: {
        status: nextStatus,
        updatedAt: now,
        ...(nextStatus === 'revoked' ? { revokedAt: now } : {}),
        ...(nextStatus === 'deleted' ? { deletedAt: now } : {}),
      },
      $inc: { credentialVersion: 1 },
    };
    if (nextStatus === 'deleted') {
      update.$unset = {
        keyHint: '',
        ciphertext: '',
        dataIv: '',
        dataAuthTag: '',
        wrappedDek: '',
        wrapIv: '',
        wrapAuthTag: '',
        kemCiphertext: '',
      };
    }
    const res = await this.db
      .collection('provider_credentials')
      .findOneAndUpdate({ workspaceId, provider }, update, { returnDocument: 'after' });
    return res ? toStoredCredentialRow(res as Record<string, unknown>) : null;
  }

  async getModelSettings(workspaceId: string): Promise<ModelSettingsRecord | null> {
    const doc = await this.db.collection('model_settings').findOne({ _id: workspaceId as never });
    return doc ? (doc as unknown as ModelSettingsRecord) : null;
  }

  async upsertModelSettings(settings: Omit<ModelSettingsRecord, 'updatedAt'>) {
    const updatedAt = new Date();
    await this.db
      .collection('model_settings')
      .updateOne(
        { _id: settings.workspaceId as never },
        { $set: { ...settings, updatedAt } },
        { upsert: true }
      );
    return { ...settings, updatedAt };
  }

  async createJobWithOutbox(input: CreateJobWithOutboxInput) {
    const now = new Date();
    const useTx = await this.hasReplicaSetTransactions();
    const jobDoc = {
      _id: input.jobId as never,
      id: input.jobId,
      workspaceId: input.workspaceId,
      kind: input.kind,
      idempotencyKey: input.idempotencyKey,
      status: 'queued' as const,
      outboxConfirmed: useTx,
      progress: null,
      resultRef: null,
      lastErrorSanitized: null,
      pendingPayloadRef: useTx ? undefined : input.payloadRef,
      pendingQueueName: useTx ? undefined : input.queueName,
      pendingMaxAttempts: useTx ? undefined : input.maxAttempts,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    const outboxDoc = {
      _id: input.outboxId as never,
      id: input.outboxId,
      jobId: input.jobId,
      workspaceId: input.workspaceId,
      queueName: input.queueName,
      jobType: input.kind,
      idempotencyKey: input.idempotencyKey,
      payloadJson: input.payloadRef,
      status: 'pending' as const,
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

    if (useTx) {
      const session = this.client.startSession();
      try {
        let deduplicated = false;
        let finalJob = jobDoc as unknown as JobRecord;
        let finalOutbox = outboxDoc as unknown as JobOutboxRecord;
        await session.withTransaction(async () => {
          try {
            await this.db.collection('jobs').insertOne(jobDoc, { session });
            await this.db.collection('job_outbox').insertOne(outboxDoc, { session });
          } catch (err) {
            if (!isDuplicateKeyError(err)) throw err;
            deduplicated = true;
            const existingJob = await this.db
              .collection('jobs')
              .findOne(
                { workspaceId: input.workspaceId, idempotencyKey: input.idempotencyKey },
                { session }
              );
            finalJob = existingJob as unknown as JobRecord;
            const existingOutbox = await this.db
              .collection('job_outbox')
              .findOne({ jobId: finalJob.id }, { session });
            finalOutbox = existingOutbox as unknown as JobOutboxRecord;
          }
        });
        return { job: finalJob, outbox: finalOutbox, deduplicated };
      } finally {
        await session.endSession();
      }
    }

    // Standalone MongoDB protocol (Rev. 5.3 Section E.2):
    // 1) Insert jobs FIRST (outboxConfirmed: false).
    // 2) Insert job_outbox SECOND (unique jobId).
    // 3) Flip outboxConfirmed: true. Never publish until outbox row exists!
    try {
      await this.db.collection('jobs').insertOne(jobDoc);
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      const existingJob = (await this.db.collection('jobs').findOne({
        workspaceId: input.workspaceId,
        idempotencyKey: input.idempotencyKey,
      })) as unknown as JobRecord;
      const existingOutbox = (await this.db
        .collection('job_outbox')
        .findOne({ jobId: existingJob.id })) as unknown as JobOutboxRecord;
      return { job: existingJob, outbox: existingOutbox, deduplicated: true };
    }

    try {
      await this.db.collection('job_outbox').insertOne(outboxDoc);
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }
    await this.db.collection('jobs').updateOne(
      { _id: input.jobId as never },
      {
        $set: { outboxConfirmed: true, updatedAt: new Date() },
        $unset: { pendingPayloadRef: '', pendingQueueName: '', pendingMaxAttempts: '' },
      }
    );
    return {
      job: { ...(jobDoc as unknown as JobRecord), outboxConfirmed: true },
      outbox: outboxDoc as unknown as JobOutboxRecord,
      deduplicated: false,
    };
  }

  async reconcileOrphanJobs(graceSeconds: number): Promise<number> {
    const cutoff = new Date(Date.now() - graceSeconds * 1000);
    const orphans = await this.db
      .collection('jobs')
      .find({ status: 'queued', outboxConfirmed: false, createdAt: { $lte: cutoff } })
      .limit(50)
      .toArray();
    let repaired = 0;
    for (const j of orphans) {
      const now = new Date();
      try {
        await this.db.collection('job_outbox').insertOne({
          _id: `reconciled_${String(j.id)}` as never,
          id: `reconciled_${String(j.id)}`,
          jobId: String(j.id),
          workspaceId: String(j.workspaceId),
          queueName: String(j.pendingQueueName ?? 'ai-jobs'),
          jobType: String(j.kind),
          idempotencyKey: String(j.idempotencyKey),
          payloadJson: (j.pendingPayloadRef as Record<string, unknown>) ?? {},
          status: 'pending',
          attempts: 0,
          maxAttempts: Number(j.pendingMaxAttempts ?? 10),
          nextAttemptAt: now,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: null,
          lastErrorSanitized: null,
          dispatchedAt: null,
          createdAt: now,
          updatedAt: now,
        });
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
      }
      await this.db.collection('jobs').updateOne(
        { _id: j._id },
        {
          $set: { outboxConfirmed: true, updatedAt: now },
          $unset: { pendingPayloadRef: '', pendingQueueName: '', pendingMaxAttempts: '' },
        }
      );
      repaired += 1;
    }
    return repaired;
  }

  async getJobWithDetails(workspaceId: string, jobId: string) {
    const job = await this.db.collection('jobs').findOne({ workspaceId, id: jobId });
    if (!job) return null;
    const outbox = await this.db.collection('job_outbox').findOne({ jobId });
    const steps = await this.db
      .collection('job_steps')
      .find({ jobId })
      .sort({ stepKey: 1 })
      .toArray();
    return {
      job: job as unknown as JobRecord,
      outbox: (outbox as unknown as JobOutboxRecord) ?? null,
      steps: steps as unknown as JobStepRecord[],
    };
  }

  async claimJobForWorker(jobId: string) {
    const res = await this.db
      .collection('jobs')
      .findOneAndUpdate(
        { id: jobId, status: { $in: ['queued', 'failed'] } },
        { $set: { status: 'running', updatedAt: new Date() } },
        { returnDocument: 'after' }
      );
    if (res) return 'claimed';
    const existing = await this.db
      .collection('jobs')
      .findOne({ id: jobId }, { projection: { status: 1 } });
    if (existing?.status === 'completed') return 'already_completed';
    return 'busy_or_missing';
  }

  async updateJobStatus(params: {
    jobId: string;
    status: JobRecord['status'];
    progress?: number | null;
    resultRef?: Record<string, unknown> | null;
    lastErrorSanitized?: string | null;
  }) {
    const now = new Date();
    const set: Record<string, unknown> = { status: params.status, updatedAt: now };
    if (params.progress !== undefined) set.progress = params.progress;
    if (params.resultRef !== undefined) set.resultRef = params.resultRef;
    if (params.lastErrorSanitized !== undefined) set.lastErrorSanitized = params.lastErrorSanitized;
    if (
      params.status === 'completed' ||
      params.status === 'failed' ||
      params.status === 'cancelled'
    ) {
      set.completedAt = now;
    }
    await this.db.collection('jobs').updateOne({ id: params.jobId }, { $set: set });
  }

  async claimPendingOutboxBatch(batchSize: number, leaseToken: string, leaseMs: number) {
    const claimed: JobOutboxRecord[] = [];
    for (let i = 0; i < batchSize; i += 1) {
      const now = new Date();
      const doc = await this.db.collection('job_outbox').findOneAndUpdate(
        {
          $or: [
            { status: 'pending', nextAttemptAt: { $lte: now } },
            { status: 'leased', leaseExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            status: 'leased',
            leaseToken,
            leaseExpiresAt: new Date(now.getTime() + leaseMs),
            updatedAt: now,
          },
        },
        { sort: { nextAttemptAt: 1 }, returnDocument: 'after' }
      );
      if (!doc) break;
      claimed.push(doc as unknown as JobOutboxRecord);
    }
    return claimed;
  }

  async markOutboxDispatched(outboxId: string, leaseToken: string) {
    const now = new Date();
    await this.db.collection('job_outbox').updateOne(
      { id: outboxId, leaseToken },
      {
        $set: {
          status: 'dispatched',
          dispatchedAt: now,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: now,
        },
      }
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
    await this.db.collection('job_outbox').updateOne(
      { id: params.outboxId, leaseToken: params.leaseToken },
      {
        $set: {
          status: params.terminal ? 'failed_terminal' : 'pending',
          attempts: params.attempts,
          nextAttemptAt: params.nextAttemptAt,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: params.errorCode,
          lastErrorSanitized: params.errorSanitized,
          updatedAt: new Date(),
        },
      }
    );
  }

  async getOutboxLagCount(): Promise<number> {
    return this.db
      .collection('job_outbox')
      .countDocuments({ status: { $in: ['pending', 'leased'] } });
  }

  async getJobStep(jobId: string, stepKey: string): Promise<JobStepRecord | null> {
    const doc = await this.db.collection('job_steps').findOne({ jobId, stepKey });
    return doc ? (doc as unknown as JobStepRecord) : null;
  }

  async upsertJobStep(step: Omit<JobStepRecord, 'updatedAt'>) {
    await this.db
      .collection('job_steps')
      .updateOne(
        { jobId: step.jobId, stepKey: step.stepKey },
        { $set: { ...step, updatedAt: new Date() } },
        { upsert: true }
      );
  }

  async createDocument(doc: Omit<DocumentRecord, 'createdAt' | 'updatedAt'>) {
    const now = new Date();
    const res = await this.db.collection('documents').findOneAndUpdate(
      { workspaceId: doc.workspaceId, contentHash: doc.contentHash },
      {
        $set: { updatedAt: now },
        $setOnInsert: { ...doc, _id: doc.id as never, createdAt: now },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return res as unknown as DocumentRecord;
  }

  async getDocument(workspaceId: string, documentId: string): Promise<DocumentRecord | null> {
    const doc = await this.db.collection('documents').findOne({ workspaceId, id: documentId });
    return doc ? (doc as unknown as DocumentRecord) : null;
  }

  async deleteDocumentCascade(workspaceId: string, documentId: string): Promise<string | null> {
    const doc = await this.db
      .collection('documents')
      .findOneAndDelete({ workspaceId, id: documentId });
    await this.db.collection('document_chunks').deleteMany({ workspaceId, documentId });
    return doc && typeof doc.storageKey === 'string' ? doc.storageKey : null;
  }

  async saveDocumentChunks(chunks: DocumentChunkRecord[]) {
    for (const c of chunks) {
      await this.db
        .collection('document_chunks')
        .updateOne(
          { workspaceId: c.workspaceId, documentId: c.documentId, chunkIndex: c.chunkIndex },
          { $set: { ...c, _id: c.id as never } },
          { upsert: true }
        );
    }
  }

  async listDocumentChunks(workspaceId: string, documentId?: string) {
    const filter = documentId ? { workspaceId, documentId } : { workspaceId };
    const docs = await this.db
      .collection('document_chunks')
      .find(filter)
      .sort({ documentId: 1, chunkIndex: 1 })
      .toArray();
    return docs as unknown as DocumentChunkRecord[];
  }

  async ensureConversation(conv: Omit<ConversationRecord, 'createdAt' | 'updatedAt'>) {
    const now = new Date();
    await this.db
      .collection('conversations')
      .updateOne(
        { _id: conv.id as never },
        { $setOnInsert: { ...conv, createdAt: now, updatedAt: now } },
        { upsert: true }
      );
  }

  async appendMessage(msg: Omit<MessageRecord, 'createdAt'>) {
    const createdAt = new Date();
    await this.db.collection('messages').insertOne({ ...msg, _id: msg.id as never, createdAt });
    return { ...msg, createdAt };
  }

  async listMessages(workspaceId: string, conversationId: string): Promise<MessageRecord[]> {
    const docs = await this.db
      .collection('messages')
      .find({ workspaceId, conversationId })
      .sort({ createdAt: 1 })
      .toArray();
    return docs as unknown as MessageRecord[];
  }

  async recordUsage(event: Omit<UsageEventRecord, 'createdAt'>) {
    await this.db
      .collection('usage_events')
      .insertOne({ ...event, _id: event.id as never, createdAt: new Date() });
  }

  async purgeWorkspaceOperationalData(workspaceId: string): Promise<string[]> {
    const docs = await this.db
      .collection('documents')
      .find({ workspaceId }, { projection: { storageKey: 1 } })
      .toArray();
    const keys = docs.map((d) => String(d.storageKey));
    await this.db.collection('documents').deleteMany({ workspaceId });
    await this.db.collection('document_chunks').deleteMany({ workspaceId });
    await this.db.collection('conversations').deleteMany({ workspaceId });
    await this.db.collection('messages').deleteMany({ workspaceId });
    await this.db.collection('jobs').deleteMany({ workspaceId });
    await this.db.collection('job_outbox').deleteMany({ workspaceId });
    await this.db.collection('model_settings').deleteMany({ workspaceId });
    await this.db.collection('usage_events').deleteMany({ workspaceId });
    await this.db.collection('provider_credentials').updateMany(
      { workspaceId },
      {
        $set: { status: 'deleted', deletedAt: new Date(), updatedAt: new Date() },
        $inc: { credentialVersion: 1 },
        $unset: {
          keyHint: '',
          ciphertext: '',
          dataIv: '',
          dataAuthTag: '',
          wrappedDek: '',
          wrapIv: '',
          wrapAuthTag: '',
          kemCiphertext: '',
        },
      }
    );
    return keys;
  }

  async cleanupExpiredRecords(now: Date) {
    const nonces = await this.db
      .collection('s2s_replay_nonces')
      .deleteMany({ expiresAt: { $lt: now } });
    const outbox = await this.db.collection('job_outbox').deleteMany({
      $or: [
        { status: 'dispatched', dispatchedAt: { $lt: new Date(now.getTime() - 7 * 86_400_000) } },
        {
          status: 'failed_terminal',
          updatedAt: { $lt: new Date(now.getTime() - 30 * 86_400_000) },
        },
      ],
    });
    const jobs = await this.db.collection('jobs').deleteMany({
      status: { $in: ['completed', 'failed', 'cancelled'] },
      completedAt: { $lt: new Date(now.getTime() - 30 * 86_400_000) },
    });
    return {
      noncesDeleted: nonces.deletedCount,
      outboxDeleted: outbox.deletedCount,
      jobsDeleted: jobs.deletedCount,
    };
  }
}
