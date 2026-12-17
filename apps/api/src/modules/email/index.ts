import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { createTransport } from 'nodemailer';
import { createQueue, createWorker } from '../../platform/jobs.js';

const EMAIL_QUEUE = 'email';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/**
 * Hands the message to a worker. Besides being faster, this keeps response times equal whether or
 * not an address has an account. Jobs hold one-time links, so they are deleted once finished.
 */
export function createEmailQueue(redis: Redis, log: FastifyBaseLogger) {
  const queue = createQueue<EmailMessage>(EMAIL_QUEUE, { redis, log });
  return {
    async send(message: EmailMessage): Promise<void> {
      await queue.add('send', message, {
        attempts: 6,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: true,
      });
    },
    close: () => queue.close(),
  };
}

export type Mailer = (message: EmailMessage) => Promise<void>;

/** Sends right away. Only workers do this, so a slow mail server never holds up a request. */
export function createMailer(smtpUrl: string, from: string): Mailer {
  const transport = createTransport(smtpUrl);
  return async (message) => {
    await transport.sendMail({ from, ...message });
  };
}

export function startEmailWorker(redis: Redis, mailer: Mailer, log: FastifyBaseLogger) {
  return createWorker<EmailMessage>(EMAIL_QUEUE, (job) => mailer(job.data), {
    redis,
    log,
    concurrency: 5,
  });
}
