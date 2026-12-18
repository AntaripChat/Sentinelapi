import { z } from 'zod';
import { idSchema, timestampSchema } from './common.js';
import { severitySchema } from './alerts.js';
import { environmentTypeSchema } from './projects.js';

const name = z.string().max(300);
const count = z.int().min(0).max(1e9);

/** The SDK's report about the app's configuration. Only names, flags and counts. */
export const postureSchema = z.strictObject({
  routes: z
    .array(
      z.strictObject({
        method: z.string().regex(/^[A-Z-]{1,10}$/),
        url: name,
        hasBodySchema: z.boolean(),
        hasQuerySchema: z.boolean(),
        anonymousSuccess: z.boolean(),
      }),
    )
    .max(2_000),
  plugins: z.array(z.string().max(100)).max(100),
  responses: z.strictObject({
    sampled: count,
    httpsRequests: count,
    httpRequests: count,
    headerCounts: z.record(z.string().max(100), count).refine((v) => Object.keys(v).length <= 50),
    hstsMaxAgeMin: count.nullable(),
    serverHeaderHasVersion: z.boolean(),
    cors: z.strictObject({ wildcard: z.boolean(), credentials: z.boolean(), echoedOrigins: count }),
    cookies: z.strictObject({
      total: count,
      withoutSecure: count,
      withoutHttpOnly: count,
      withoutSameSite: count,
    }),
    status429: count,
  }),
});
export type PostureReport = z.infer<typeof postureSchema>;

export const postureBatchSchema = z.strictObject({
  environment: z.string().toUpperCase().pipe(environmentTypeSchema),
  sdk: z.strictObject({ name: z.string().max(60), version: z.string().max(30) }),
  posture: postureSchema,
});

export const FINDING_STATUSES = [
  'OPEN',
  'ACKNOWLEDGED',
  'FIXED',
  'ACCEPTED_RISK',
  'FALSE_POSITIVE',
] as const;
export const findingStatusSchema = z.enum(FINDING_STATUSES);
export type FindingStatus = z.infer<typeof findingStatusSchema>;
export const evidenceSourceSchema = z.enum([
  'SDK_POSTURE',
  'TELEMETRY',
  'OPENAPI_SPEC',
  'SAFE_HTTP_CHECK',
]);

const oneOrMany = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (value) => (value === undefined ? undefined : [value].flat()),
    z.array(item).optional(),
  );

export const findingsQuerySchema = z.object({
  environmentId: idSchema,
  severity: oneOrMany(severitySchema),
  status: oneOrMany(findingStatusSchema),
  ruleId: z.string().max(20).optional(),
});

export const findingSchema = z.object({
  id: idSchema,
  environmentId: idSchema,
  ruleId: z.string(),
  title: z.string(),
  severity: severitySchema,
  status: findingStatusSchema,
  source: evidenceSourceSchema,
  description: z.string(),
  endpoint: z.object({ id: idSchema.nullable(), method: z.string(), route: z.string() }).nullable(),
  affectedConfig: z.string().nullable(),
  detectedAt: timestampSchema,
  lastSeenAt: timestampSchema,
  resolvedAt: timestampSchema.nullable(),
});
export type Finding = z.infer<typeof findingSchema>;
/** At most 500, the most severe first. An environment rarely has more than a few dozen. */
export const findingListSchema = z.object({ data: z.array(findingSchema), truncated: z.boolean() });
export const findingDetailSchema = findingSchema.extend({
  impact: z.string(),
  remediation: z.string(),
  evidence: z.record(z.string(), z.unknown()),
  statusNote: z.string().nullable(),
  lastScanId: idSchema,
});
export type FindingDetail = z.infer<typeof findingDetailSchema>;

/** FIXED is missing on purpose: only a scan that ran the check may say that. */
export const updateFindingSchema = z
  .strictObject({
    status: z.enum(['OPEN', 'ACKNOWLEDGED', 'ACCEPTED_RISK', 'FALSE_POSITIVE']),
    note: z.string().trim().max(500).optional(),
  })
  .refine(
    (input) => !['ACCEPTED_RISK', 'FALSE_POSITIVE'].includes(input.status) || Boolean(input.note),
    { path: ['note'], error: 'Explain the decision, so others can follow it later' },
  );

export const createScanSchema = z.strictObject({
  environmentId: idSchema,
  includeSafeChecks: z.boolean().default(false),
});
export const scanSchema = z.object({
  id: idSchema,
  environmentId: idSchema,
  trigger: z.enum(['MANUAL', 'SCHEDULED', 'SPEC_UPLOADED', 'POSTURE_CHANGED']),
  status: z.enum(['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED']),
  sources: z.array(evidenceSourceSchema),
  checksRun: z.int(),
  checksSkipped: z.record(z.string(), z.string()),
  score: z.int().nullable(),
  engineVersion: z.string(),
  createdAt: timestampSchema,
  completedAt: timestampSchema.nullable(),
});
export type Scan = z.infer<typeof scanSchema>;
export const scanListSchema = z.object({ data: z.array(scanSchema) });
export const scansQuerySchema = z.object({ environmentId: idSchema });

export const securityScoreSchema = z.object({
  /** Null until a scan has completed. */
  score: z.int().nullable(),
  scoreVersion: z.int(),
  checksTotal: z.int(),
  checksRun: z.int(),
  skipped: z.array(z.object({ ruleId: z.string(), title: z.string(), reason: z.string() })),
  deductions: z.array(
    z.object({
      ruleId: z.string(),
      title: z.string(),
      severity: severitySchema,
      findings: z.int(),
      points: z.number(),
    }),
  ),
  acceptedRisks: z.int(),
  lastScan: scanSchema.nullable(),
});
export type SecurityScore = z.infer<typeof securityScoreSchema>;

export const uploadSpecSchema = z.strictObject({
  /** JSON or YAML text of an OpenAPI 3 document, at most 2 MB. */
  content: z.string().min(2).max(2_000_000),
});
export const apiSpecSchema = z.object({
  id: idSchema,
  openapiVersion: z.string(),
  title: z.string().nullable(),
  operations: z.int(),
  createdAt: timestampSchema,
});
export const apiSpecListSchema = z.object({ data: z.array(apiSpecSchema) });
