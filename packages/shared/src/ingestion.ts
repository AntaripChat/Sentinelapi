import { z } from 'zod';
import { idSchema } from './common.js';
import { environmentTypeSchema } from './projects.js';

export const MAX_EVENTS_PER_BATCH = 500;

export const ERROR_CATEGORIES = [
  'NONE',
  'VALIDATION',
  'AUTHENTICATION',
  'AUTHORIZATION',
  'NOT_FOUND',
  'RATE_LIMITED',
  'CLIENT_OTHER',
  'SERVER',
  'TIMEOUT',
  'ABORTED',
] as const;
export const errorCategorySchema = z.enum(ERROR_CATEGORIES);

/** One finished request, as the SDK reports it. */
export const ingestedEventSchema = z.strictObject({
  occurredAt: z.iso.datetime(),
  method: z.string().regex(/^[A-Z-]{1,10}$/),
  route: z.string().min(1).max(300),
  status: z.int().min(100).max(599),
  durationMs: z.number().min(0).max(86_400_000),
  errorCategory: errorCategorySchema,
  correlationId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
});
export type IngestedEvent = z.infer<typeof ingestedEventSchema>;

/** Events stay unchecked here, so that one bad event does not cost the whole batch. */
export const ingestBatchSchema = z.strictObject({
  batchId: idSchema,
  environment: z.string().toUpperCase().pipe(environmentTypeSchema),
  sdk: z.strictObject({ name: z.string().max(60), version: z.string().max(30) }),
  droppedCount: z.int().min(0).default(0),
  events: z.array(z.unknown()).max(MAX_EVENTS_PER_BATCH),
});

export const ingestResponseSchema = z.object({
  accepted: z.int(),
  rejected: z.int(),
  /** Why the first rejected event was refused. */
  firstError: z.string().optional(),
});
