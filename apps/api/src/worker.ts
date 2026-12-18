/** Background jobs. Also serves health checks, so the container can be monitored. */
import { createClient } from '@sentinelapi/database';
import { createSystemDatabase } from '@sentinelapi/database/system';
import { startChecks } from './modules/detection/index.js';
import { createMailer, startEmailWorker } from './modules/email/index.js';
import {
  INGEST_QUEUE,
  storeBatch,
  type IngestJob,
  type PostureJob,
} from './modules/ingestion/index.js';
import { startMaintenance } from './modules/maintenance/index.js';
import { createNotifyQueue, startNotifyWorker } from './modules/notifications/index.js';
import { createScanQueue, startScanWorker, storePosture } from './modules/security/index.js';
import { buildApp } from './platform/build-app.js';
import { loadWorkerConfig } from './platform/config.js';
import { createWorker } from './platform/jobs.js';
import { connectRedis, createWorkerRedis } from './platform/redis.js';
import { exitOnStartupError, run } from './platform/run.js';
import { createSafeHttpClient } from './platform/safe-http.js';

async function main(): Promise<void> {
  const config = loadWorkerConfig(process.env);
  const db = createClient({
    url: config.DATABASE_URL_APP,
    maxConnections: config.DATABASE_POOL_SIZE,
  });
  const systemDb = createSystemDatabase({ url: config.DATABASE_URL_SYSTEM, maxConnections: 4 });
  const redis = createWorkerRedis(config.REDIS_QUEUE_URL);
  const app = await buildApp({
    config,
    mode: 'worker',
    checks: { postgres: () => systemDb.ping(), redisQueue: () => redis.ping() },
  });
  connectRedis(redis, app.log);
  const { log } = app;

  // Raw events need somewhere to go before the first batch is saved.
  await systemDb.ensureEventPartitions(new Date(), 7);

  const mailer = createMailer(config.SMTP_URL, config.EMAIL_FROM);
  const http = createSafeHttpClient({ allowPrivateTargets: config.ALLOW_PRIVATE_TARGETS });
  const notifyQueue = createNotifyQueue(redis, log);
  const scanQueue = createScanQueue(redis, log);
  const checks = startChecks({
    db,
    systemDb,
    http,
    redis,
    log,
    appUrl: config.APP_URL,
    notify: (organizationId, ids) => notifyQueue.add(organizationId, ids),
    scans: scanQueue,
  });
  const workers = [
    createWorker<IngestJob | PostureJob>(
      INGEST_QUEUE,
      async (job) => {
        if (job.name === 'posture') await storePosture(db, scanQueue, job.data as PostureJob);
        else await storeBatch(db, job.data as IngestJob);
      },
      {
        redis,
        log,
        concurrency: 4,
      },
    ),
    startEmailWorker(redis, mailer, log),
    startNotifyWorker(db, redis, mailer, log),
    startScanWorker(db, http, redis, log),
  ];
  const maintenance = await startMaintenance({
    redis,
    systemDb,
    log,
    rawRetentionDays: config.RAW_RETENTION_DAYS,
    extraJobs: checks.jobs,
  });

  app.addHook('onClose', async () => {
    // Schedules first, so nothing new arrives while running jobs finish.
    await maintenance.close();
    await checks.close();
    await Promise.all(workers.map((worker) => worker.close()));
    await notifyQueue.close();
    await scanQueue.close();
    redis.disconnect();
    await db.$disconnect();
    await systemDb.close();
  });
  await run(app, config);
}

main().catch(exitOnStartupError);
