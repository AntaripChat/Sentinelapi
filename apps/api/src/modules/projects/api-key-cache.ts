import type { Redis } from 'ioredis';
import { z } from 'zod';

const TTL_SECONDS = 60;
const cacheKey = (prefix: string) => `api-key:${prefix}`;

const entrySchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  environmentId: z.string(),
  environmentType: z.enum(['DEVELOPMENT', 'STAGING', 'PRODUCTION']),
  monitoringEnabled: z.boolean(),
  /** SHA-256 in hexadecimal. The key itself is never stored. */
  secretHash: z.string(),
});
export type CachedApiKey = z.infer<typeof entrySchema>;

export type ApiKeyCache = ReturnType<typeof createApiKeyCache>;

/**
 * Saves a database lookup per batch. Entries live for a minute at most, which also limits how long
 * a change can go unnoticed if deleting the entry fails.
 */
export function createApiKeyCache(redis: Redis) {
  return {
    /** `null` means "known to be invalid"; `undefined` means "not cached". */
    async get(prefix: string): Promise<CachedApiKey | null | undefined> {
      const value = await redis.get(cacheKey(prefix));
      if (value === null) return undefined;
      return entrySchema.nullable().parse(JSON.parse(value));
    },

    async set(prefix: string, entry: CachedApiKey | null): Promise<void> {
      await redis.set(cacheKey(prefix), JSON.stringify(entry), 'EX', TTL_SECONDS);
    },

    /** Never fails: the change is already saved, and the entry expires by itself. */
    async forget(prefixes: string[]): Promise<void> {
      if (prefixes.length === 0) return;
      await redis.del(...prefixes.map(cacheKey)).catch(() => undefined);
    },
  };
}
