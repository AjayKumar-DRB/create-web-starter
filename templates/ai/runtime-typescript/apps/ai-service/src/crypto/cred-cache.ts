import { ByokCryptoError, type ByokCredentialStatus } from './types.js';

export interface AuthoritativeCredentialMeta {
  id: string;
  workspaceId: string;
  provider: string;
  status: ByokCredentialStatus;
  credentialVersion: number;
  kemKeyVersion: number;
}

export interface CredentialCacheOptions {
  ttlSeconds?: number;
  maxEntries?: number;
  now?: () => number;
}

interface CacheEntry {
  plaintextKey: string;
  expiresAtMs: number;
}

/**
 * Bounded process-local plaintext credential cache (default TTL 60s, max 500 entries).
 * NEVER bypasses authoritative DB status + credential_version checks.
 * Setting ttlSeconds = 0 disables caching entirely (strict per-request decryption).
 */
export class ByokCredentialCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, CacheEntry>();

  constructor(options: CredentialCacheOptions = {}) {
    const ttlSeconds = options.ttlSeconds ?? 60;
    const maxEntries = options.maxEntries ?? 500;
    if (ttlSeconds < 0) throw new Error('BYOK cache ttlSeconds must be >= 0');
    if (maxEntries < 0) throw new Error('BYOK cache maxEntries must be >= 0');
    this.ttlMs = ttlSeconds * 1000;
    this.maxEntries = maxEntries;
    this.now = options.now ?? (() => Date.now());
  }

  private static makeKey(meta: AuthoritativeCredentialMeta): string {
    return `${meta.workspaceId}:${meta.provider}:${meta.id}:${meta.credentialVersion}:${meta.kemKeyVersion}`;
  }

  get(meta: AuthoritativeCredentialMeta): string | null {
    if (this.ttlMs === 0 || this.maxEntries === 0) return null;
    const key = ByokCredentialCache.makeKey(meta);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.entries.delete(key);
      return null;
    }
    // Refresh LRU position
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.plaintextKey;
  }

  set(meta: AuthoritativeCredentialMeta, plaintextKey: string): void {
    if (this.ttlMs === 0 || this.maxEntries === 0) return;
    // Evict any older versions for the same (workspaceId, provider)
    this.invalidateProvider(meta.workspaceId, meta.provider);
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    this.entries.set(ByokCredentialCache.makeKey(meta), {
      plaintextKey,
      expiresAtMs: this.now() + this.ttlMs,
    });
  }

  invalidateProvider(workspaceId: string, provider: string): void {
    const prefix = `${workspaceId}:${provider}:`;
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

export interface CredentialResolutionStore {
  getAuthoritativeMeta(
    workspaceId: string,
    provider: string
  ): Promise<AuthoritativeCredentialMeta | null>;
  loadEnvelope(credentialId: string): Promise<string>;
}

/**
 * Resolves the effective provider credential per Rev. 5.3 Section E.8:
 * - Always performs an authoritative DB lookup first (even on cache hits).
 * - DB error -> fail closed 503 (never serve stale cache).
 * - revoked / invalid / deleted tombstone -> fail closed (never fall back to app key).
 * - active -> match cache strictly on (workspace, provider, id, credentialVersion, kemKeyVersion).
 * - genuinely absent (null) -> app key only if workspace policy explicitly allows.
 */
export async function resolveByokOrAppKey(params: {
  workspaceId: string;
  provider: string;
  allowAppKeyFallback: boolean;
  appEnvKey?: string;
  cache: ByokCredentialCache;
  fetchAuthoritativeMeta: () => Promise<AuthoritativeCredentialMeta | null>;
  decryptCurrent: (meta: AuthoritativeCredentialMeta) => Promise<string>;
}): Promise<{ apiKey: string; source: 'byok' | 'app'; credentialVersion: number | null }> {
  let meta: AuthoritativeCredentialMeta | null;
  try {
    meta = await params.fetchAuthoritativeMeta();
  } catch (err) {
    throw new ByokCryptoError(
      'SERVICE_UNAVAILABLE',
      'Operational database unavailable; failing closed without using cached or fallback credentials.',
      true,
      { cause: err }
    );
  }

  if (meta === null) {
    if (params.allowAppKeyFallback && params.appEnvKey && params.appEnvKey.length > 0) {
      return { apiKey: params.appEnvKey, source: 'app', credentialVersion: null };
    }
    throw new ByokCryptoError(
      'PROVIDER_NOT_CONFIGURED',
      `No provider credential configured for "${params.provider}".`
    );
  }

  if (meta.status === 'revoked') {
    params.cache.invalidateProvider(params.workspaceId, params.provider);
    throw new ByokCryptoError(
      'BYOK_KEY_INACTIVE',
      `BYOK credential for "${params.provider}" is revoked.`
    );
  }
  if (meta.status === 'invalid') {
    params.cache.invalidateProvider(params.workspaceId, params.provider);
    throw new ByokCryptoError(
      'BYOK_INVALID_KEY',
      `BYOK credential for "${params.provider}" is marked invalid.`
    );
  }
  if (meta.status === 'deleted') {
    params.cache.invalidateProvider(params.workspaceId, params.provider);
    throw new ByokCryptoError(
      'BYOK_KEY_DELETED',
      `BYOK credential for "${params.provider}" was deleted (tombstoned).`
    );
  }

  const cached = params.cache.get(meta);
  if (cached !== null) {
    return { apiKey: cached, source: 'byok', credentialVersion: meta.credentialVersion };
  }

  // Cache miss or version mismatch -> evict any old version and decrypt current envelope
  params.cache.invalidateProvider(params.workspaceId, params.provider);
  const plaintext = await params.decryptCurrent(meta);
  params.cache.set(meta, plaintext);
  return { apiKey: plaintext, source: 'byok', credentialVersion: meta.credentialVersion };
}
