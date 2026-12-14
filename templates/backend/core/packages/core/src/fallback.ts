import type { CacheStore, RateLimiter } from './ports.js';

const MAX_IN_MEMORY_BUCKETS = 10_000;

/**
 * Direct-database fallback when Redis is disabled.
 */
export class NoopCacheStore implements CacheStore {
  async get<T>(_key: string): Promise<T | null> {
    return null;
  }

  async set(_key: string, _value: unknown, _ttlSeconds: number): Promise<void> {}

  async del(_key: string): Promise<void> {}
}

/**
 * Bounded single-instance in-memory rate limiter when Redis is disabled or in dev fallback.
 * Not shared across horizontally scaled instances.
 */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  async consume(
    key: string,
    limit: number,
    windowSeconds: number
  ): Promise<{ allowed: boolean; remaining: number }> {
    const now = Date.now();
    const existing = this.buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      if (this.buckets.size >= MAX_IN_MEMORY_BUCKETS) {
        this.evictStaleOrOldest(now);
      }
      this.buckets.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
      return { allowed: true, remaining: Math.max(0, limit - 1) };
    }

    existing.count += 1;
    const allowed = existing.count <= limit;
    return { allowed, remaining: Math.max(0, limit - existing.count) };
  }

  private evictStaleOrOldest(now: number): void {
    for (const [k, bucket] of this.buckets.entries()) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= MAX_IN_MEMORY_BUCKETS) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
      }
    }
  }
}
