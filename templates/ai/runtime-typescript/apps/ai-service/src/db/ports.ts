import type {
  AiProviderId,
  ByokCredentialStatus,
  JobStatus,
  JobStepStatus,
  OutboxStatus,
  VectorIndexStatus,
} from '{{PROJECT_SCOPE}}/ai-contracts';
import type { AuthoritativeCredentialMeta, EncryptedCredentialEnvelope } from '../crypto/index.js';
import type { ReplayNonceStore } from '../security/s2s-verifier.js';

export interface StoredCredentialRow {
  meta: AuthoritativeCredentialMeta;
  keyHint: string | null;
  kemKeyId: string | null;
  validatedAt: Date | null;
  revokedAt: Date | null;
  deletedAt: Date | null;
  envelope: EncryptedCredentialEnvelope | null;
}

export interface ModelSettingsRecord {
  workspaceId: string;
  defaultProvider: AiProviderId;
  defaultChatModel: string | null;
  embeddingProvider: AiProviderId | null;
  embeddingModel: string | null;
  embeddingDimensions: number | null;
  activeVectorIndexId: string | null;
  featureOverrides: Record<string, { provider: AiProviderId; model: string }>;
  updatedByUserId: string | null;
  updatedAt: Date;
}

export interface JobRecord {
  id: string;
  workspaceId: string;
  kind: string;
  idempotencyKey: string;
  status: JobStatus;
  outboxConfirmed: boolean;
  progress: number | null;
  resultRef: Record<string, unknown> | null;
  lastErrorSanitized: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface JobOutboxRecord {
  id: string;
  jobId: string;
  workspaceId: string;
  queueName: string;
  jobType: string;
  idempotencyKey: string;
  payloadJson: Record<string, unknown>;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  lastErrorCode: string | null;
  lastErrorSanitized: string | null;
  dispatchedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface JobStepRecord {
  jobId: string;
  stepKey: string;
  status: JobStepStatus;
  externalIdempotencyKey: string | null;
  attemptCount: number;
  outputRef: Record<string, unknown> | null;
  lastErrorSanitized: string | null;
  updatedAt: Date;
}

export interface DocumentRecord {
  id: string;
  workspaceId: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  storageKey: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentChunkRecord {
  id: string;
  workspaceId: string;
  documentId: string;
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
}

export interface ConversationRecord {
  id: string;
  workspaceId: string;
  userId: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MessageRecord {
  id: string;
  workspaceId: string;
  conversationId: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  provider: string | null;
  model: string | null;
  createdAt: Date;
}

export interface UsageEventRecord {
  id: string;
  workspaceId: string;
  userId: string;
  requestId: string;
  provider: string;
  model: string;
  operation: string;
  credentialSource: 'byok' | 'app';
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  latencyMs: number;
  createdAt: Date;
}

export interface VectorIndexRecord {
  id: string;
  indexVersion: number;
  embeddingProvider: AiProviderId;
  embeddingModel: string;
  dimensions: number;
  status: VectorIndexStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface VectorMatch {
  id: string;
  documentId: string;
  chunkId: string;
  score: number;
  metadata: Record<string, unknown>;
}

export interface CreateJobWithOutboxInput {
  jobId: string;
  outboxId: string;
  workspaceId: string;
  kind: string;
  queueName: string;
  idempotencyKey: string;
  payloadRef: Record<string, unknown>;
  maxAttempts: number;
}

export interface OperationalDb extends ReplayNonceStore {
  readonly kind: 'postgres' | 'mongodb';
  healthCheck(): Promise<void>;
  close(): Promise<void>;

  // BYOK credentials (monotonic credential_version + tombstones)
  getAuthoritativeCredentialMeta(
    workspaceId: string,
    provider: AiProviderId
  ): Promise<AuthoritativeCredentialMeta | null>;
  getCredentialRow(
    workspaceId: string,
    provider: AiProviderId
  ): Promise<StoredCredentialRow | null>;
  listCredentialRows(workspaceId: string): Promise<StoredCredentialRow[]>;
  upsertCredentialEnvelope(params: {
    envelope: EncryptedCredentialEnvelope;
    keyHint: string;
    createdByUserId: string;
    status?: ByokCredentialStatus;
  }): Promise<StoredCredentialRow>;
  tombstoneCredential(
    workspaceId: string,
    provider: AiProviderId,
    nextStatus: 'revoked' | 'invalid' | 'deleted'
  ): Promise<StoredCredentialRow | null>;

  // Runtime model settings
  getModelSettings(workspaceId: string): Promise<ModelSettingsRecord | null>;
  upsertModelSettings(
    settings: Omit<ModelSettingsRecord, 'updatedAt'>
  ): Promise<ModelSettingsRecord>;

  // Authoritative jobs, transactional outbox & step checkpoints
  createJobWithOutbox(input: CreateJobWithOutboxInput): Promise<{
    job: JobRecord;
    outbox: JobOutboxRecord;
    deduplicated: boolean;
  }>;
  getJobWithDetails(
    workspaceId: string,
    jobId: string
  ): Promise<{ job: JobRecord; outbox: JobOutboxRecord | null; steps: JobStepRecord[] } | null>;
  claimJobForWorker(jobId: string): Promise<'claimed' | 'already_completed' | 'busy_or_missing'>;
  updateJobStatus(params: {
    jobId: string;
    status: JobStatus;
    progress?: number | null;
    resultRef?: Record<string, unknown> | null;
    lastErrorSanitized?: string | null;
  }): Promise<void>;
  claimPendingOutboxBatch(
    batchSize: number,
    leaseToken: string,
    leaseMs: number
  ): Promise<JobOutboxRecord[]>;
  markOutboxDispatched(outboxId: string, leaseToken: string): Promise<void>;
  markOutboxFailed(params: {
    outboxId: string;
    leaseToken: string;
    attempts: number;
    terminal: boolean;
    nextAttemptAt: Date;
    errorCode: string;
    errorSanitized: string;
  }): Promise<void>;
  reconcileOrphanJobs(graceSeconds: number): Promise<number>;
  getOutboxLagCount(): Promise<number>;

  // Step checkpoints
  getJobStep(jobId: string, stepKey: string): Promise<JobStepRecord | null>;
  upsertJobStep(step: Omit<JobStepRecord, 'updatedAt'>): Promise<void>;

  // Documents & chunks
  createDocument(doc: Omit<DocumentRecord, 'createdAt' | 'updatedAt'>): Promise<DocumentRecord>;
  getDocument(workspaceId: string, documentId: string): Promise<DocumentRecord | null>;
  deleteDocumentCascade(workspaceId: string, documentId: string): Promise<string | null>;
  saveDocumentChunks(chunks: DocumentChunkRecord[]): Promise<void>;
  listDocumentChunks(workspaceId: string, documentId?: string): Promise<DocumentChunkRecord[]>;

  // Memory (long-term conversations/messages, separate from LangGraph checkpoints)
  appendMessage(msg: Omit<MessageRecord, 'createdAt'>): Promise<MessageRecord>;
  listMessages(workspaceId: string, conversationId: string): Promise<MessageRecord[]>;
  ensureConversation(conv: Omit<ConversationRecord, 'createdAt' | 'updatedAt'>): Promise<void>;

  // Usage & lifecycle
  recordUsage(event: Omit<UsageEventRecord, 'createdAt'>): Promise<void>;
  purgeWorkspaceOperationalData(workspaceId: string): Promise<string[]>;
  cleanupExpiredRecords(now: Date): Promise<{
    noncesDeleted: number;
    outboxDeleted: number;
    jobsDeleted: number;
  }>;
}

export interface VectorDb {
  readonly kind: 'postgres' | 'mongodb';
  healthCheck(): Promise<void>;
  close(): Promise<void>;
  listIndexes(): Promise<VectorIndexRecord[]>;
  getIndex(indexId: string): Promise<VectorIndexRecord | null>;
  createIndex(input: {
    id: string;
    indexVersion: number;
    embeddingProvider: AiProviderId;
    embeddingModel: string;
    dimensions: number;
    status: VectorIndexStatus;
  }): Promise<VectorIndexRecord>;
  activateIndex(indexId: string): Promise<VectorIndexRecord>;
  upsertEmbeddings(params: {
    indexId: string;
    workspaceId: string;
    rows: Array<{
      id: string;
      documentId: string;
      chunkId: string;
      embedding: number[];
      metadata: Record<string, unknown>;
    }>;
  }): Promise<void>;
  search(params: {
    indexId: string;
    workspaceId: string;
    queryEmbedding: number[];
    topK: number;
    documentId?: string;
  }): Promise<VectorMatch[]>;
  deleteByDocument(workspaceId: string, documentId: string): Promise<void>;
  deleteByWorkspace(workspaceId: string): Promise<void>;
}
