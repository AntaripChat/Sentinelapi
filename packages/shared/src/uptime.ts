import { z } from 'zod';
import { timestampSchema } from './common.js';

export const CHECK_INTERVALS_SECONDS = [60, 120, 300, 600] as const;
export const verificationMethodSchema = z.enum(['DNS_TXT', 'WELL_KNOWN_FILE']);

export const setTargetSchema = z.strictObject({
  /** Only the origin, such as https://api.example.com. */
  baseUrl: z.url({ protocol: /^https?$/ }).max(500),
  healthPath: z
    .string()
    .max(200)
    .regex(/^\/[\w\-./~%]*$/, 'Start with "/" and leave out query strings')
    .default('/health'),
  checkIntervalSeconds: z.literal(CHECK_INTERVALS_SECONDS).default(60),
  uptimeEnabled: z.boolean().default(true),
  /** Lets security scans send up to five harmless requests. */
  safeChecksEnabled: z.boolean().default(true),
});

export const targetSchema = z.object({
  baseUrl: z.string(),
  healthPath: z.string(),
  checkIntervalSeconds: z.int(),
  uptimeEnabled: z.boolean(),
  safeChecksEnabled: z.boolean(),
  verifiedAt: timestampSchema.nullable(),
  /** What to publish to prove control of the host. */
  verification: z.object({
    dnsName: z.string(),
    dnsValue: z.string(),
    fileUrl: z.string(),
    fileContent: z.string(),
  }),
});
export type Target = z.infer<typeof targetSchema>;
/** Wrapped, because "no target yet" is a normal answer. */
export const targetResponseSchema = z.object({ target: targetSchema.nullable() });

export const verifyTargetSchema = z.strictObject({
  method: verificationMethodSchema,
  /** The user states that they may monitor this host. Recorded in the audit log. */
  authorized: z.literal(true, 'Confirm that you are allowed to monitor this host'),
});

export const uptimeSchema = z.object({
  /** Share of successful checks; null without checks. */
  uptime: z.number().nullable(),
  checks: z.int(),
  recent: z.array(
    z.object({
      checkedAt: timestampSchema,
      isUp: z.boolean(),
      statusCode: z.int().nullable(),
      latencyMs: z.int().nullable(),
      failureReason: z.string().nullable(),
    }),
  ),
});
export type Uptime = z.infer<typeof uptimeSchema>;
