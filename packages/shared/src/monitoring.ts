import { z } from 'zod';
import { idSchema, pageOf, pageQuerySchema, timestampSchema } from './common.js';
import { errorCategorySchema } from './ingestion.js';
import { environmentTypeSchema } from './projects.js';

const MAX_RANGE_MS = 400 * 86_400_000;

/** `from` is included, `to` is not. */
const rangeSchema = z.object({ from: z.iso.datetime(), to: z.iso.datetime() });
const checkRange = ({ from, to }: z.infer<typeof rangeSchema>) => {
  const length = Date.parse(to) - Date.parse(from);
  return length > 0 && length <= MAX_RANGE_MS;
};
const rangeError = { path: ['to'], message: 'Must be after "from" and at most 400 days later' };

export const metricsQuerySchema = rangeSchema
  .extend({ environmentId: idSchema, endpointId: idSchema.optional() })
  .refine(checkRange, rangeError);
export type MetricsQuery = z.infer<typeof metricsQuerySchema>;
export const endpointsQuerySchema = rangeSchema
  .extend({ environmentId: idSchema })
  .refine(checkRange, rangeError);
export const rangeQuerySchema = rangeSchema.refine(checkRange, rangeError);

const summaryShape = {
  requests: z.int(),
  successful: z.int(),
  clientErrors: z.int(),
  /** Status 500 and above, or aborted before an answer was sent. */
  failed: z.int(),
  /** Failed requests divided by all requests; null without any request. */
  errorRate: z.number().nullable(),
  avgMs: z.number().nullable(),
  p95Ms: z.number().nullable(),
  p99Ms: z.number().nullable(),
};
export const metricsSummarySchema = z.object(summaryShape);
export type MetricsSummary = z.infer<typeof metricsSummarySchema>;

export const metricsSchema = z.object({
  resolutionSeconds: z.int(),
  totals: metricsSummarySchema,
  /** Only periods with data. A missing period means that nothing was received. */
  series: z.array(
    metricsSummarySchema.extend({
      at: timestampSchema,
      status: z.object({
        '2xx': z.int(),
        '3xx': z.int(),
        '4xx': z.int(),
        '5xx': z.int(),
        aborted: z.int(),
      }),
    }),
  ),
});
export type Metrics = z.infer<typeof metricsSchema>;

export const endpointSchema = z.object({
  id: idSchema,
  environmentId: idSchema,
  method: z.string(),
  route: z.string(),
  isSensitive: z.boolean(),
  firstSeenAt: timestampSchema,
  lastSeenAt: timestampSchema,
});
export type Endpoint = z.infer<typeof endpointSchema>;
export const endpointListSchema = z.object({
  data: z.array(endpointSchema.extend(summaryShape)),
});
export const updateEndpointSchema = z.strictObject({ isSensitive: z.boolean() });

export const eventsQuerySchema = pageQuerySchema.extend({
  environmentId: idSchema,
  endpointId: idSchema.optional(),
  failedOnly: z.stringbool().default(false),
});
export const eventSchema = z.object({
  id: idSchema,
  occurredAt: timestampSchema,
  method: z.string(),
  route: z.string(),
  status: z.int(),
  durationMs: z.number(),
  errorCategory: errorCategorySchema,
  correlationId: z.string().nullable(),
});
export type MonitoringEvent = z.infer<typeof eventSchema>;
export const eventPageSchema = pageOf(eventSchema);

/**
 * - `NO_DATA`: nothing was ever received
 * - `SILENT`: the SDK has stopped reporting
 * - `DOWN`, `DEGRADED`: a downtime alert, or another health alert, is open
 */
export const HEALTH_STATES = ['HEALTHY', 'DEGRADED', 'DOWN', 'SILENT', 'NO_DATA'] as const;
export const healthStateSchema = z.enum(HEALTH_STATES);
export type HealthState = z.infer<typeof healthStateSchema>;

export const projectHealthSchema = z.object({
  data: z.array(
    z.object({
      environmentId: idSchema,
      type: environmentTypeSchema,
      state: healthStateSchema,
      lastSeenAt: timestampSchema.nullable(),
      openAlerts: z.int(),
      /** The last 24 hours. */
      summary: metricsSummarySchema,
      /** Share of successful checks in the last 24 hours; null without checks. */
      uptime: z.number().nullable(),
    }),
  ),
});
export type ProjectHealth = z.infer<typeof projectHealthSchema>;

export const usageSchema = z.object({
  periodStart: timestampSchema,
  eventsIngested: z.int(),
  monthlyEventLimit: z.int(),
});
