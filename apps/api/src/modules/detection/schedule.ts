import { TenantScope, withTenant, type PrismaClient } from '@sentinelapi/database';
import type { EnvironmentRef, SystemDatabase } from '@sentinelapi/database/system';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { createQueue, createWorker } from '../../platform/jobs.js';
import type { SafeHttpClient } from '../../platform/safe-http.js';
import { createScan, type ScanQueue } from '../security/index.js';
import { checkTarget, repeatVerification } from '../uptime/index.js';
import { evaluateEnvironment } from './evaluate.js';

interface Options {
  db: PrismaClient;
  systemDb: SystemDatabase;
  http: SafeHttpClient;
  redis: Redis;
  log: FastifyBaseLogger;
  appUrl: string;
  notify: (organizationId: string, notificationIds: string[]) => Promise<void>;
  scans: ScanQueue;
}

type CheckJob = EnvironmentRef & { at: string };

const onceEach = { removeOnComplete: true, removeOnFail: 1_000 } as const;
const jobId = ({ environmentId }: EnvironmentRef, at: Date) => `${environmentId}_${at.getTime()}`;

/** Turns "every minute" into one small job per environment, so slow ones do not hold up others. */
export function startChecks(options: Options) {
  const { db, systemDb, http, redis, log, appUrl, notify, scans } = options;
  const uptimeQueue = createQueue<CheckJob>('uptime', { redis, log });
  const detectQueue = createQueue<CheckJob>('detect', { redis, log });

  // No retries: a failed check is a result, and the next one is a minute away.
  const uptimeWorker = createWorker<CheckJob>(
    'uptime',
    (job) => checkTarget(db, http, job.data, new Date(job.data.at)),
    { redis, log, concurrency: 50 },
  );
  const detectWorker = createWorker<CheckJob>(
    'detect',
    async ({ data }) => {
      const result = await evaluateEnvironment(db, data, appUrl, new Date());
      await notify(data.organizationId, result.notificationIds);
      if (result.errors.length > 0) throw new AggregateError(result.errors, 'rules failed');
    },
    { redis, log, concurrency: 10 },
  );

  const addAll = (queue: typeof uptimeQueue, refs: EnvironmentRef[], minute: Date) =>
    queue.addBulk(
      refs.map((ref) => ({
        name: 'check',
        data: { ...ref, at: minute.toISOString() },
        opts: { ...onceEach, jobId: jobId(ref, minute) },
      })),
    );
  const startOfMinute = (now: Date) => new Date(Math.floor(now.getTime() / 60_000) * 60_000);

  return {
    jobs: {
      'schedule-uptime': {
        pattern: '* * * * *',
        run: async (now: Date) => {
          const minute = startOfMinute(now);
          await addAll(uptimeQueue, await systemDb.listDueTargets(minute), minute);
        },
      },
      'schedule-detection': {
        // Half a minute later, when uptime checks have finished and the last batches have arrived.
        pattern: '30 * * * * *',
        run: async (now: Date) => {
          await addAll(
            detectQueue,
            await systemDb.listEnvironmentsToEvaluate(now),
            startOfMinute(now),
          );
        },
      },
      'send-waiting-notifications': {
        pattern: '45 * * * * *',
        run: async (now: Date) => {
          const before = new Date(now.getTime() - 60_000);
          for (const { organizationId, ids } of await systemDb.listWaitingNotifications(before)) {
            await notify(organizationId, ids);
          }
        },
      },
      'scheduled-scans': {
        pattern: '0 4 * * *',
        run: async () => {
          for (const ref of await systemDb.listEnvironmentsToScan(new Date())) {
            const scan = await withTenant(db, TenantScope.forJob(ref.organizationId), (tx) =>
              createScan(tx, ref, 'SCHEDULED', null),
            );
            await scans.add({
              organizationId: ref.organizationId,
              scanId: scan.id,
              includeSafeChecks: ref.safeChecks,
            });
          }
        },
      },
      'repeat-verification': {
        pattern: '15 3 * * *',
        run: async (now: Date) => {
          for (const ref of await systemDb.listTargetsToVerifyAgain(now)) {
            await repeatVerification(db, http, ref, now);
          }
        },
      },
    },
    async close() {
      await Promise.all([uptimeWorker.close(), detectWorker.close()]);
      await Promise.all([uptimeQueue.close(), detectQueue.close()]);
    },
  };
}
