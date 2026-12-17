import { TenantScope, withTenant, type PrismaClient } from '@sentinelapi/database';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { createQueue, createWorker } from '../../platform/jobs.js';
import type { Mailer } from '../email/index.js';
import { recipientsOf } from './notifications.service.js';

const NOTIFY_QUEUE = 'notify';
const ATTEMPTS = 6;

interface NotifyJob {
  organizationId: string;
  notificationId: string;
}

export function createNotifyQueue(redis: Redis, log: FastifyBaseLogger) {
  const queue = createQueue<NotifyJob>(NOTIFY_QUEUE, { redis, log });
  return {
    async add(organizationId: string, notificationIds: string[]): Promise<void> {
      await queue.addBulk(
        notificationIds.map((notificationId) => ({
          name: 'deliver',
          data: { organizationId, notificationId },
          opts: {
            // Adding the same notification again while it is waiting or retrying does nothing.
            jobId: notificationId,
            attempts: ATTEMPTS,
            // 2, 4, 8, 16 and 32 minutes: about an hour in total.
            backoff: { type: 'exponential', delay: 120_000 },
            removeOnComplete: true,
            removeOnFail: true,
          },
        })),
      );
    },
    close: () => queue.close(),
  };
}

/** Sends one notification and saves the outcome. */
export async function deliver(
  db: PrismaClient,
  mailer: Mailer,
  { organizationId, notificationId }: NotifyJob,
  lastAttempt: boolean,
): Promise<void> {
  const scope = TenantScope.forJob(organizationId);
  const notification = await withTenant(db, scope, (tx) =>
    tx.notification.findFirst({
      where: { id: notificationId, status: 'PENDING' },
      include: { user: true, channel: true },
    }),
  );
  if (!notification) return;
  const { user, channel, title, body } = notification;
  const recipients = channel
    ? channel.enabled && !channel.deletedAt
      ? recipientsOf(channel)
      : []
    : user && !user.deletedAt
      ? [user.email]
      : [];

  const save = (data: object) =>
    withTenant(db, scope, (tx) =>
      tx.notification.updateMany({
        where: { id: notificationId },
        data: { ...data, attempts: { increment: 1 } },
      }),
    );
  if (recipients.length === 0) {
    await save({ status: 'SUPPRESSED', lastErrorCode: 'no_recipient' });
    return;
  }
  try {
    for (const to of recipients) await mailer({ to, subject: title, text: body });
    await save({ status: 'SENT', sentAt: new Date(), lastErrorCode: null });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown';
    const lastErrorCode = code.slice(0, 60);
    await save({ lastErrorCode, ...(lastAttempt && { status: 'FAILED' }) });
    throw error;
  }
}

export function startNotifyWorker(
  db: PrismaClient,
  redis: Redis,
  mailer: Mailer,
  log: FastifyBaseLogger,
) {
  return createWorker<NotifyJob>(
    NOTIFY_QUEUE,
    (job) => deliver(db, mailer, job.data, job.attemptsMade + 1 >= ATTEMPTS),
    { redis, log, concurrency: 5 },
  );
}
