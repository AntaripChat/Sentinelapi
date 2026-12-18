import type { PrismaClient } from '@sentinelapi/database';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { createQueue, createWorker } from '../../platform/jobs.js';
import type { SafeHttpClient } from '../../platform/safe-http.js';
import { runScan, type ScanJob } from './scan.js';

const SCAN_QUEUE = 'scan';

export type ScanQueue = ReturnType<typeof createScanQueue>;

export function createScanQueue(redis: Redis, log: FastifyBaseLogger) {
  const queue = createQueue<ScanJob>(SCAN_QUEUE, { redis, log });
  return {
    async add(job: ScanJob): Promise<void> {
      await queue.add('scan', job, {
        jobId: job.scanId,
        attempts: 2,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: { count: 1_000 },
      });
    },
    close: () => queue.close(),
  };
}

export function startScanWorker(
  db: PrismaClient,
  http: SafeHttpClient,
  redis: Redis,
  log: FastifyBaseLogger,
) {
  return createWorker<ScanJob>(SCAN_QUEUE, (job) => runScan(db, http, job.data, () => new Date()), {
    redis,
    log,
    concurrency: 2,
  });
}
