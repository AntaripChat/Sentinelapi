import { createSystemDatabase } from '@sentinelapi/database/system';
import { createIngestQueue, ingestionRoutes } from './modules/ingestion/index.js';
import { createApiKeyCache, createKeyAuthenticator } from './modules/projects/index.js';
import { buildApp } from './platform/build-app.js';
import type { IngestConfig } from './platform/config.js';
import { createRateLimiter } from './platform/rate-limit.js';
import { connectRedis, createRequestRedis } from './platform/redis.js';

/**
 * Telemetry intake. It only looks up keys and writes to the queue, so it needs no access to tenant
 * data, and it keeps accepting cached keys while PostgreSQL is down.
 */
export async function createIngest(config: IngestConfig, now = () => new Date()) {
  const systemDb = createSystemDatabase({ url: config.DATABASE_URL_SYSTEM, maxConnections: 3 });
  const queueRedis = createRequestRedis(config.REDIS_QUEUE_URL);
  const cacheRedis = createRequestRedis(config.REDIS_CACHE_URL);

  const app = await buildApp({
    config,
    mode: 'ingest',
    checks: {
      redisQueue: () => queueRedis.ping(),
      redisCache: () => cacheRedis.ping(),
    },
    access: {
      authenticateApiKey: createKeyAuthenticator(systemDb, createApiKeyCache(cacheRedis), now),
    },
  });
  connectRedis(queueRedis, app.log);
  connectRedis(cacheRedis, app.log);

  const queue = createIngestQueue(queueRedis, app.log, config.INGEST_MAX_QUEUE_DEPTH);
  const limiter = createRateLimiter(cacheRedis);
  await app.register(ingestionRoutes, { prefix: '/api/v1', queue, limiter, now });

  app.addHook('onClose', async () => {
    await queue.close();
    queueRedis.disconnect();
    cacheRedis.disconnect();
    await systemDb.close();
  });
  return app;
}
