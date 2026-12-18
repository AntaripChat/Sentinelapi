import { z } from 'zod';
import { idSchema, pageOf, slugSchema, timestampSchema } from './common.js';

export const ENVIRONMENT_TYPES = ['DEVELOPMENT', 'STAGING', 'PRODUCTION'] as const;
export const environmentTypeSchema = z.enum(ENVIRONMENT_TYPES);

/** Raw events are never kept longer than this. An environment may choose less. */
export const MAX_RAW_RETENTION_DAYS = 7;

export const scanScheduleSchema = z.enum(['daily', 'off']);

export const environmentSchema = z.object({
  id: idSchema,
  type: environmentTypeSchema,
  monitoringEnabled: z.boolean(),
  rawRetentionDays: z.int(),
  scanSchedule: scanScheduleSchema,
  securityScore: z.int().nullable(),
  lastSeenAt: timestampSchema.nullable(),
});
export type Environment = z.infer<typeof environmentSchema>;

const projectNameSchema = z.string().trim().min(2, 'Use at least 2 characters').max(120);
const descriptionSchema = z.string().trim().max(500);

export const projectSchema = z.object({
  id: idSchema,
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  createdAt: timestampSchema,
  environments: z.array(environmentSchema),
});
export type Project = z.infer<typeof projectSchema>;
export const projectPageSchema = pageOf(projectSchema);

export const createProjectSchema = z.strictObject({
  name: projectNameSchema,
  description: descriptionSchema.optional(),
});
export const updateProjectSchema = z.strictObject({
  name: projectNameSchema.optional(),
  slug: slugSchema.optional(),
  description: descriptionSchema.nullable().optional(),
});
export const updateEnvironmentSchema = z.strictObject({
  monitoringEnabled: z.boolean().optional(),
  scanSchedule: scanScheduleSchema.optional(),
  rawRetentionDays: z.int().min(1).max(MAX_RAW_RETENTION_DAYS).optional(),
});

export const createApiKeySchema = z.strictObject({
  name: z.string().trim().min(1, 'Enter a name').max(80),
});
export const apiKeySchema = z.object({
  id: idSchema,
  name: z.string(),
  prefix: z.string(),
  lastUsedAt: timestampSchema.nullable(),
  revokedAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
});
export type ApiKey = z.infer<typeof apiKeySchema>;
export const apiKeyPageSchema = pageOf(apiKeySchema);
/** `key` is the only time the full key is ever returned. */
export const createdApiKeySchema = apiKeySchema.extend({ key: z.string() });
