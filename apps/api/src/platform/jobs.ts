import { Queue, Worker, type Job } from 'bullmq';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';

interface Connection {
  redis: Redis;
  log: FastifyBaseLogger;
}

/** A queue whose errors are logged instead of crashing the process. */
export function createQueue<Data>(name: string, { redis, log }: Connection): Queue<Data> {
  const queue = new Queue<Data>(name, { connection: redis });
  queue.on('error', (err) => log.error({ err, queue: name }, 'queue error'));
  return queue;
}

/** A worker that logs failures. Handlers must be safe to run twice for the same job. */
export function createWorker<Data>(
  name: string,
  handler: (job: Job<Data>) => Promise<unknown>,
  { redis, log, concurrency = 1 }: Connection & { concurrency?: number },
): Worker<Data> {
  const worker = new Worker<Data>(name, handler, { connection: redis, concurrency });
  worker.on('error', (err) => log.error({ err, queue: name }, 'worker error'));
  // Only the name and number: job data can hold addresses and one-time links.
  worker.on('failed', (job, err) =>
    log.error({ err, queue: name, job: job?.name, attempt: job?.attemptsMade }, 'job failed'),
  );
  return worker;
}
