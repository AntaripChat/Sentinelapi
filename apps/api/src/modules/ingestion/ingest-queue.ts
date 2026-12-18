import type { IngestedEvent, PostureReport } from '@sentinelapi/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { AppError } from '../../platform/errors.js';
import { createQueue } from '../../platform/jobs.js';

export const INGEST_QUEUE = 'ingest';
const RETRY_AFTER_SECONDS = 10;
/** Asking Redis for the length on every request would cost more than it is worth. */
const DEPTH_CHECK_INTERVAL_MS = 500;

export interface IngestJob {
  organizationId: string;
  environmentId: string;
  apiKeyId: string;
  batchId: string;
  droppedCount: number;
  receivedAt: string;
  events: IngestedEvent[];
}

/** A configuration report of the SDK, see packages/sdk-node/src/posture.ts. */
export interface PostureJob {
  organizationId: string;
  environmentId: string;
  receivedAt: string;
  posture: PostureReport;
}

export interface IngestQueue {
  add(job: IngestJob): Promise<void>;
  addPosture(job: PostureJob): Promise<void>;
  close(): Promise<void>;
}

const overloaded = () =>
  new AppError(503, 'OVERLOADED', 'Too much data is waiting. Try again later', RETRY_AFTER_SECONDS);

/** Refuses new work while too much is waiting, so the queue cannot fill the memory of Redis. */
export function createIngestQueue(
  redis: Redis,
  log: FastifyBaseLogger,
  maxDepth: number,
): IngestQueue {
  const queue = createQueue<IngestJob | PostureJob>(INGEST_QUEUE, { redis, log });
  let full = false;
  let checkedAt = 0;

  return {
    async add(job) {
      try {
        if (Date.now() - checkedAt > DEPTH_CHECK_INTERVAL_MS) {
          checkedAt = Date.now();
          const depth = await queue.getWaitingCount();
          if (depth >= maxDepth && !full) log.warn({ depth }, 'ingest queue is full');
          full = depth >= maxDepth;
        }
        if (full) throw overloaded();
        await queue.add('batch', job, {
          // A batch that is sent twice while the first copy still waits is stored only once.
          jobId: `${job.environmentId}_${job.batchId}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: true,
          removeOnFail: { count: 1_000 },
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        log.error({ err: error }, 'could not queue a batch');
        throw overloaded();
      }
    },
    async addPosture(job) {
      try {
        await queue.add('posture', job, {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: true,
          removeOnFail: { count: 100 },
        });
      } catch (error) {
        log.error({ err: error }, 'could not queue a configuration report');
        throw overloaded();
      }
    },
    close: () => queue.close(),
  };
}
