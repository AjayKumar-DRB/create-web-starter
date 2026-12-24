import crypto from 'node:crypto';
import type { AiProviderId } from '{{PROJECT_SCOPE}}/ai-contracts';
import type { OperationalDb, VectorDb } from '../db/ports.js';
import type { DocumentStoragePort } from '../storage/local-fs.js';

export function scopedThreadId(workspaceId: string, threadId: string): string {
  return `${workspaceId}:${threadId}`;
}

export async function enqueueDocumentDeletion(params: {
  operationalDb: OperationalDb;
  workspaceId: string;
  documentId: string;
  idempotencyKey?: string;
}) {
  const jobId = `job_${crypto.randomUUID()}`;
  const outboxId = `obx_${crypto.randomUUID()}`;
  return params.operationalDb.createJobWithOutbox({
    jobId,
    outboxId,
    workspaceId: params.workspaceId,
    kind: 'document.delete',
    queueName: 'ai-jobs',
    idempotencyKey: params.idempotencyKey ?? `doc-delete:${params.documentId}`,
    payloadRef: { workspaceId: params.workspaceId, documentId: params.documentId },
    maxAttempts: 10,
  });
}

export async function executeDocumentDeletionSaga(params: {
  operationalDb: OperationalDb;
  vectorDb: VectorDb;
  storage: DocumentStoragePort;
  workspaceId: string;
  documentId: string;
}): Promise<{ storageDeleted: boolean }> {
  await params.vectorDb.deleteByDocument(params.workspaceId, params.documentId);
  const storageKey = await params.operationalDb.deleteDocumentCascade(
    params.workspaceId,
    params.documentId
  );
  if (storageKey) {
    await params.storage.deleteObject(params.workspaceId, storageKey);
    return { storageDeleted: true };
  }
  return { storageDeleted: false };
}

export async function executeWorkspacePurgeSaga(params: {
  operationalDb: OperationalDb;
  vectorDb: VectorDb;
  storage: DocumentStoragePort;
  workspaceId: string;
}): Promise<{ objectsCleared: number }> {
  await params.vectorDb.deleteByWorkspace(params.workspaceId);
  const storageKeys = await params.operationalDb.purgeWorkspaceOperationalData(params.workspaceId);
  await params.storage.deleteWorkspacePrefix(params.workspaceId);
  return { objectsCleared: storageKeys.length };
}

export function keyHintFromApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  return trimmed.length <= 4 ? '****' : `...${trimmed.slice(-4)}`;
}

export function buildCredentialProbeConfig(provider: AiProviderId): {
  provider: AiProviderId;
  endpoint: string;
} {
  if (provider === 'openai') {
    return { provider, endpoint: 'https://api.openai.com/v1/models' };
  }
  if (provider === 'anthropic') {
    return { provider, endpoint: 'https://api.anthropic.com/v1/models' };
  }
  return { provider, endpoint: 'https://generativelanguage.googleapis.com/v1beta/models' };
}
