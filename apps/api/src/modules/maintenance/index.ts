import type { SystemDatabase } from '@sentinelapi/database/system';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { createQueue, createWorker } from '../../platform/jobs.js';

export const MAINTENANCE_QUEUE = 'maintenance';
const PARTITIONS_AHEAD_DAYS = 7;
const PURGE_AFTER_DAYS = 30;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

interface MaintenanceOptions {
  redis: Redis;
  systemDb: SystemDatabase;
  log: FastifyBaseLogger;
  rawRetentionDays: number;
  /** Jobs that belong to other modules but only need a schedule. */
  extraJobs?: Record<string, { pattern: string; run: (now: Date) => Promise<unknown> }>;
}

/** Scheduled housekeeping. Every job is safe to run twice. */
export async function startMaintenance(options: MaintenanceOptions) {
  const { redis, systemDb, log, rawRetentionDays } = options;
  const ago = (now: Date, ms: number) => new Date(now.getTime() - ms);

  const jobs: Record<string, { pattern: string; run: (now: Date) => Promise<unknown> }> = {
    'ensure-event-partitions': {
      pattern: '0 1 * * *',
      run: (now) => systemDb.ensureEventPartitions(now, PARTITIONS_AHEAD_DAYS),
    },
    // Keeps the current hour and day fresh.
    'roll-up-recent': {
      pattern: '*/5 * * * *',
      run: async (now) => {
        await systemDb.rollUp('HOUR', ago(now, HOUR_MS));
        await systemDb.rollUp('DAY', ago(now, HOUR_MS));
      },
    },
    // Includes events that arrived up to a day late.
    'roll-up-late-events': {
      pattern: '7 * * * *',
      run: async (now) => {
        await systemDb.rollUp('HOUR', ago(now, 26 * HOUR_MS));
        await systemDb.rollUp('DAY', ago(now, 26 * HOUR_MS));
      },
    },
    'apply-retention': {
      pattern: '30 2 * * *',
      run: async (now) => ({
        // The oldest day is dropped only once all of it has expired.
        partitions: await systemDb.dropEventPartitionsBefore(ago(now, rawRetentionDays * DAY_MS)),
        rows: await systemDb.deleteExpired(now),
        purged: await systemDb.purgeDeleted(ago(now, PURGE_AFTER_DAYS * DAY_MS)),
      }),
    },
    ...options.extraJobs,
  };

  const queue = createQueue(MAINTENANCE_QUEUE, { redis, log });
  const worker = createWorker(
    MAINTENANCE_QUEUE,
    async (job) => {
      const task = jobs[job.name];
      if (!task) throw new Error(`Unknown maintenance job: ${job.name}`);
      const result = await task.run(new Date());
      log.info({ job: job.name, result }, 'maintenance job done');
    },
    { redis, log, concurrency: 2 },
  );

  const jobOptions = {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: 100,
    removeOnFail: 1_000,
  } as const;
  // Upsert, so several workers starting together still give one schedule.
  for (const [name, { pattern }] of Object.entries(jobs)) {
    await queue.upsertJobScheduler(name, { pattern, tz: 'UTC' }, { name, opts: jobOptions });
  }
  // Also once now: a new installation must not wait until 01:00 for its first partition.
  await queue.add('ensure-event-partitions', {}, jobOptions);

  return {
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
