import type { Redis } from 'ioredis';

export interface FallbackRateLimiter {
  consume(
    key: string,
    limit: number,
    windowSeconds: number
  ): Promise<{ allowed: boolean; remaining: number }>;
}

export class RedisRateLimitUnavailableError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'SERVICE_UNAVAILABLE';

  constructor(message = 'Authentication rate limiting service is temporarily unavailable') {
    super(message);
    this.name = 'RedisRateLimitUnavailableError';
  }
}

export interface RedisRateLimiterOptions {
  nodeEnv: 'development' | 'test' | 'production';
  fallbackLimiter: FallbackRateLimiter;
}

export class RedisRateLimiter {
  private degraded = false;

  constructor(
    private readonly redis: Redis,
    private readonly options: RedisRateLimiterOptions
  ) {}

  async consume(
    key: string,
    limit: number,
    windowSeconds: number
  ): Promise<{ allowed: boolean; remaining: number }> {
    const redisKey = `ratelimit:${key}`;
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      if (this.redis.status !== 'ready') {
        throw new Error(`Redis client not ready (status=${this.redis.status})`);
      }

      const tx = this.redis.multi();
      tx.incr(redisKey);
      tx.expire(redisKey, windowSeconds, 'NX');
      const results = await tx.exec();
      if (!results || results[0]?.[0]) {
        throw results?.[0]?.[0] ?? new Error('Redis rate limit transaction failed');
      }

      if (this.degraded) {
        this.degraded = false;
        console.info(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            component: 'rate-limiter',
            event: 'redis_rate_limit_recovered',
          })
        );
      }

      const count = Number(results[0]?.[1] ?? 1);
      return {
        allowed: count <= limit,
        remaining: Math.max(0, limit - count),
      };
    } catch (err) {
      this.degraded = true;
      const msg = err instanceof Error ? err.message : String(err);

      if (this.options.nodeEnv === 'production') {
        console.error(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            component: 'rate-limiter',
            event: 'redis_rate_limit_unavailable_fail_closed',
            message: msg,
          })
        );
        throw new RedisRateLimitUnavailableError();
      }

      console.warn(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          component: 'rate-limiter',
          event: 'redis_rate_limit_dev_fallback',
          message: msg,
        })
      );
      return this.options.fallbackLimiter.consume(key, limit, windowSeconds);
    }
  }
}
