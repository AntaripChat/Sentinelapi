import type { Redis } from 'ioredis';
import { AppError } from './errors.js';

export interface Limit {
  /** Names the counter, for example "login:ip". */
  scope: string;
  max: number;
  windowSeconds: number;
}

// One script, so counting and setting the expiry cannot be separated by a crash.
const COUNT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }`;

export type RateLimiter = ReturnType<typeof createRateLimiter>;

/** Counters live in Redis, so every server process shares them. */
export function createRateLimiter(redis: Redis) {
  const unavailable = () =>
    new AppError(503, 'OVERLOADED', 'The service is temporarily unavailable', 5);

  async function count(limit: Limit, key: string) {
    const [hits, ttlMs] = (await redis.eval(
      COUNT_SCRIPT,
      1,
      `limit:${limit.scope}:${key}`,
      limit.windowSeconds * 1000,
    )) as [number, number];
    return { hits, retryAfter: Math.max(1, Math.ceil(ttlMs / 1000)) };
  }

  return {
    /**
     * Counts one use and throws 429 above the limit.
     * Without Redis it refuses by default; `failOpen` lets the request through instead.
     */
    async consume(limit: Limit, key: string, { failOpen = false } = {}): Promise<void> {
      let result;
      try {
        result = await count(limit, key);
      } catch {
        if (failOpen) return;
        throw unavailable();
      }
      if (result.hits > limit.max) {
        throw new AppError(
          429,
          'RATE_LIMITED',
          'Too many attempts. Try again later',
          result.retryAfter,
        );
      }
    },

    /** Throws 429 while `key` is blocked by `recordFailure`. */
    async assertNotDelayed(scope: string, key: string): Promise<void> {
      let ttlMs: number;
      try {
        ttlMs = await redis.pttl(`delay:${scope}:${key}`);
      } catch {
        throw unavailable();
      }
      if (ttlMs > 0) {
        throw new AppError(
          429,
          'RATE_LIMITED',
          'Too many attempts. Try again later',
          Math.ceil(ttlMs / 1000),
        );
      }
    },

    /** After `freeAttempts` failures, each further one doubles the wait, up to `maxDelaySeconds`. */
    async recordFailure(
      scope: string,
      key: string,
      { freeAttempts = 5, maxDelaySeconds = 900 } = {},
    ): Promise<void> {
      const { hits } = await count(
        { scope: `failures:${scope}`, max: 0, windowSeconds: 86_400 },
        key,
      );
      if (hits < freeAttempts) return;
      const delay = Math.min(maxDelaySeconds, 15 * 2 ** Math.min(hits - freeAttempts, 20));
      await redis.set(`delay:${scope}:${key}`, '1', 'EX', delay);
    },

    async clearFailures(scope: string, key: string): Promise<void> {
      await redis.del(`limit:failures:${scope}:${key}`, `delay:${scope}:${key}`);
    },
  };
}
