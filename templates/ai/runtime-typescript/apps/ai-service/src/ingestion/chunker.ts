import crypto from 'node:crypto';
import type { DocumentChunkRecord } from '../db/ports.js';
import { AiServiceError } from '../security/errors.js';

export const ALLOWED_UPLOAD_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'application/json',
  'application/pdf',
]);

export function validateUploadMetadata(input: {
  mimeType: string;
  sizeBytes: number;
  maxUploadBytes: number;
}): void {
  if (!ALLOWED_UPLOAD_MIMES.has(input.mimeType.toLowerCase())) {
    throw new AiServiceError(
      400,
      'VALIDATION_ERROR',
      `Unsupported document MIME type: ${input.mimeType}`
    );
  }
  if (input.sizeBytes < 1 || input.sizeBytes > input.maxUploadBytes) {
    throw new AiServiceError(
      400,
      'VALIDATION_ERROR',
      `Document size must be between 1 and ${input.maxUploadBytes} bytes.`
    );
  }
}

export function chunkDocumentText(params: {
  workspaceId: string;
  documentId: string;
  text: string;
  chunkSizeChars?: number;
  overlapChars?: number;
}): DocumentChunkRecord[] {
  const chunkSize = params.chunkSizeChars ?? 1200;
  const overlap = Math.min(params.overlapChars ?? 200, Math.floor(chunkSize / 2));
  const clean = params.text.trim();
  if (!clean) return [];

  const chunks: DocumentChunkRecord[] = [];
  let start = 0;
  let idx = 0;
  while (start < clean.length) {
    const end = Math.min(clean.length, start + chunkSize);
    const content = clean.slice(start, end);
    const chunkHash = crypto
      .createHash('sha256')
      .update(`${params.documentId}:${idx}:${content}`)
      .digest('hex')
      .slice(0, 16);
    chunks.push({
      id: `chk_${chunkHash}`,
      workspaceId: params.workspaceId,
      documentId: params.documentId,
      chunkIndex: idx,
      content,
      metadata: { startOffset: start, endOffset: end },
    });
    if (end >= clean.length) break;
    start = end - overlap;
    idx += 1;
  }
  return chunks;
}
