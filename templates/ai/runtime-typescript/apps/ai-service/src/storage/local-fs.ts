import fs from 'node:fs/promises';
import path from 'node:path';
import { AiServiceError } from '../security/errors.js';

export interface DocumentStoragePort {
  putObject(workspaceId: string, storageKey: string, content: Buffer): Promise<void>;
  getObject(workspaceId: string, storageKey: string): Promise<Buffer>;
  deleteObject(workspaceId: string, storageKey: string): Promise<void>;
  deleteWorkspacePrefix(workspaceId: string): Promise<void>;
}

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

export class LocalDocumentStorage implements DocumentStoragePort {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolveSafePath(workspaceId: string, storageKey: string): string {
    if (!SAFE_SEGMENT_RE.test(workspaceId)) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid workspace storage identifier.');
    }
    const normalized = storageKey.replace(/\\/g, '/');
    if (
      normalized.startsWith('/') ||
      !normalized.startsWith(`${workspaceId}/`) ||
      normalized.split('/').some((seg) => seg === '..' || seg === '.' || seg.length === 0)
    ) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid document storage key.');
    }
    const resolved = path.resolve(this.rootDir, normalized);
    const wsRoot = path.resolve(this.rootDir, workspaceId);
    if (!resolved.startsWith(`${wsRoot}${path.sep}`)) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Storage path escapes workspace root.');
    }
    return resolved;
  }

  async putObject(workspaceId: string, storageKey: string, content: Buffer): Promise<void> {
    const dest = this.resolveSafePath(workspaceId, storageKey);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content);
  }

  async getObject(workspaceId: string, storageKey: string): Promise<Buffer> {
    const dest = this.resolveSafePath(workspaceId, storageKey);
    return fs.readFile(dest);
  }

  async deleteObject(workspaceId: string, storageKey: string): Promise<void> {
    const dest = this.resolveSafePath(workspaceId, storageKey);
    await fs.rm(dest, { force: true });
  }

  async deleteWorkspacePrefix(workspaceId: string): Promise<void> {
    if (!SAFE_SEGMENT_RE.test(workspaceId)) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Invalid workspace storage identifier.');
    }
    const wsRoot = path.resolve(this.rootDir, workspaceId);
    await fs.rm(wsRoot, { recursive: true, force: true });
  }
}
