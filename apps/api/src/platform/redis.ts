import type { FastifyBaseLogger } from 'fastify';
import { Redis } from 'ioredis';

/** For request handlers: fails at once when Redis is down, so a request never hangs. */
export function createRequestRedis(url: string): Redis {
  return new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
}

/** For BullMQ workers, which must wait patiently for Redis to come back. */
export function createWorkerRedis(url: string): Redis {
  return new Redis(url, { lazyConnect: true, maxRetriesPerRequest: null });
}

/** Connects in the background and keeps retrying. Call once the logger exists. */
export function connectRedis(redis: Redis, log: FastifyBaseLogger): void {
  redis.on('error', (err) => log.error({ err }, 'redis error'));
  // The error event above already reports a failed first attempt.
  redis.connect().catch(() => undefined);
}
