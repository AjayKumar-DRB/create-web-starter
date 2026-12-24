import type { OperationalDb, VectorDb, VectorMatch } from '../db/ports.js';
import { AiServiceError } from '../security/errors.js';

export interface RetrievedChunkCitation extends VectorMatch {
  content: string;
}

/**
 * Workspace-pre-filtered vector retriever joining retrieval hits against canonical ai_op.document_chunks.
 */
export async function retrieveWorkspaceContext(params: {
  operationalDb: OperationalDb;
  vectorDb: VectorDb;
  workspaceId: string;
  indexId: string;
  queryEmbedding: number[];
  topK: number;
  documentId?: string;
}): Promise<RetrievedChunkCitation[]> {
  const idx = await params.vectorDb.getIndex(params.indexId);
  if (!idx) {
    throw new AiServiceError(404, 'NOT_FOUND', `Vector index not found: ${params.indexId}`);
  }
  if (params.queryEmbedding.length !== idx.dimensions) {
    throw new AiServiceError(
      422,
      'EMBEDDING_DIMENSION_MISMATCH',
      `Query embedding dimension (${params.queryEmbedding.length}) does not match index "${idx.id}" (${idx.dimensions}).`
    );
  }

  const matches = await params.vectorDb.search({
    indexId: params.indexId,
    workspaceId: params.workspaceId,
    queryEmbedding: params.queryEmbedding,
    topK: params.topK,
    documentId: params.documentId,
  });

  if (matches.length === 0) return [];
  const allChunks = await params.operationalDb.listDocumentChunks(
    params.workspaceId,
    params.documentId
  );
  const chunkMap = new Map(allChunks.map((c) => [c.id, c.content]));
  return matches.map((m) => ({
    ...m,
    content: chunkMap.get(m.chunkId) ?? '',
  }));
}
