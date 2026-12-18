import { createGunzip } from 'node:zlib';
import {
  ingestBatchSchema,
  ingestedEventSchema,
  ingestResponseSchema,
  postureBatchSchema,
  type IngestedEvent,
} from '@sentinelapi/shared';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../platform/errors.js';
import type { RateLimiter } from '../../platform/rate-limit.js';
import { requireIngestionKey } from '../../platform/route-access.js';
import type { IngestQueue } from './ingest-queue.js';

const BODY_LIMIT_BYTES = 512 * 1024;
const MAX_AGE_MS = 24 * 3_600_000;
const MAX_FUTURE_MS = 5 * 60_000;
const KEY_LIMIT = { scope: 'ingest:key', max: 600, windowSeconds: 60 };
/** The SDK sends a report only when something changes, so this is generous. */
const POSTURE_LIMIT = { scope: 'posture:key', max: 60, windowSeconds: 3600 };

interface Options {
  queue: IngestQueue;
  limiter: RateLimiter;
  now: () => Date;
}

/**
 * Unpacks gzip bodies. Fastify counts the unpacked bytes against the body limit and stops reading
 * there, so a small "zip bomb" cannot fill the memory.
 */
function acceptGzip(app: FastifyInstance): void {
  app.addHook('preParsing', (request, _reply, payload, done) => {
    const encoding = request.headers['content-encoding'];
    if (encoding === undefined || encoding === 'identity') {
      done(null, payload);
      return;
    }
    if (encoding !== 'gzip') {
      done(new AppError(415, 'BAD_REQUEST', 'Only gzip compression is supported'));
      return;
    }
    const unpacked = Object.assign(createGunzip(), { receivedEncodedLength: 0 });
    payload.on('data', (chunk: Buffer) => (unpacked.receivedEncodedLength += chunk.length));
    payload.on('error', (err) => unpacked.destroy(err));
    unpacked.on('error', (err) => Object.assign(err, { statusCode: 400 }));
    done(null, payload.pipe(unpacked));
  });
}

export const ingestionRoutes: FastifyPluginCallbackZod<Options> = (app, options, done) => {
  const { queue, limiter, now } = options;
  acceptGzip(app);

  app.post(
    '/ingestion/events',
    {
      config: { access: 'api_key' },
      bodyLimit: BODY_LIMIT_BYTES,
      schema: { body: ingestBatchSchema, response: { 202: ingestResponseSchema } },
    },
    async (request, reply) => {
      const key = requireIngestionKey(request);
      const { batchId, environment, droppedCount, events } = request.body;
      await limiter.consume(KEY_LIMIT, key.id);
      if (environment !== key.environmentType) {
        throw new AppError(
          409,
          'ENVIRONMENT_MISMATCH',
          `This key belongs to ${key.environmentType.toLowerCase()}, not ${environment.toLowerCase()}`,
        );
      }

      const at = now().getTime();
      const accepted: IngestedEvent[] = [];
      let firstError: string | undefined;
      for (const candidate of events) {
        const result = ingestedEventSchema.safeParse(candidate);
        if (!result.success) {
          const issue = result.error.issues[0];
          firstError ??= `${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'invalid'}`;
          continue;
        }
        const age = at - Date.parse(result.data.occurredAt);
        if (age > MAX_AGE_MS || age < -MAX_FUTURE_MS) {
          firstError ??= 'occurredAt: must be within the last 24 hours';
          continue;
        }
        accepted.push(result.data);
      }

      // While monitoring is switched off, batches are accepted and forgotten, so SDKs stay calm.
      if (key.monitoringEnabled) {
        await queue.add({
          organizationId: key.organizationId,
          environmentId: key.environmentId,
          apiKeyId: key.id,
          batchId,
          droppedCount,
          receivedAt: new Date(at).toISOString(),
          events: accepted,
        });
      }
      return reply.code(202).send({
        accepted: key.monitoringEnabled ? accepted.length : 0,
        rejected: events.length - accepted.length,
        ...(firstError !== undefined && { firstError }),
      });
    },
  );
  app.post(
    '/ingestion/posture',
    {
      config: { access: 'api_key' },
      bodyLimit: BODY_LIMIT_BYTES,
      schema: { body: postureBatchSchema, response: { 202: z.object({ accepted: z.boolean() }) } },
    },
    async (request, reply) => {
      const key = requireIngestionKey(request);
      await limiter.consume(POSTURE_LIMIT, key.id);
      if (request.body.environment !== key.environmentType) {
        throw new AppError(409, 'ENVIRONMENT_MISMATCH', 'This key belongs to another environment');
      }
      if (key.monitoringEnabled) {
        await queue.addPosture({
          organizationId: key.organizationId,
          environmentId: key.environmentId,
          receivedAt: now().toISOString(),
          posture: request.body.posture,
        });
      }
      return reply.code(202).send({ accepted: key.monitoringEnabled });
    },
  );
  done();
};
