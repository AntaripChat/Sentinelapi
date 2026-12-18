import { z } from 'zod';
import { emailSchema, idSchema, pageOf, pageQuerySchema, timestampSchema } from './common.js';

export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL'] as const;
export const severitySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof severitySchema>;

export const ALERT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;
export const alertStatusSchema = z.enum(ALERT_STATUSES);
export const ALERT_CATEGORIES = ['HEALTH', 'SECURITY', 'THREAT', 'ABUSE'] as const;
export const alertCategorySchema = z.enum(ALERT_CATEGORIES);
export type AlertCategory = z.infer<typeof alertCategorySchema>;

/** Rule types that exist so far. Threat and abuse rules arrive in M6. */
export const RULE_TYPES = [
  'DOWNTIME',
  'ERROR_RATE',
  'LATENCY_P95',
  'VOLUME_CHANGE',
  'CRITICAL_FINDING',
] as const;

export const RULE_CATEGORY: Record<RuleType, AlertCategory> = {
  DOWNTIME: 'HEALTH',
  ERROR_RATE: 'HEALTH',
  LATENCY_P95: 'HEALTH',
  VOLUME_CHANGE: 'HEALTH',
  CRITICAL_FINDING: 'SECURITY',
};
export const ruleTypeSchema = z.enum(RULE_TYPES);
export type RuleType = z.infer<typeof ruleTypeSchema>;

/** What a threshold means for each type, and which values make sense. */
export const RULE_LIMITS: Record<
  RuleType,
  { min: number; max: number; windows: readonly number[] }
> = {
  /** Failed checks in a row. */
  DOWNTIME: { min: 2, max: 10, windows: [300] },
  /** Share of failed requests, 0.05 = 5%. */
  ERROR_RATE: { min: 0.001, max: 1, windows: [300, 600, 900, 1800, 3600] },
  /** Milliseconds. */
  LATENCY_P95: { min: 1, max: 60_000, windows: [300, 600, 900, 1800, 3600] },
  /** Share of the usual traffic, 0.3 = less than 30% of normal. */
  VOLUME_CHANGE: { min: 0.01, max: 0.95, windows: [3600] },
  /** Open critical findings. */
  CRITICAL_FINDING: { min: 1, max: 1, windows: [300] },
};

const ruleFields = {
  name: z.string().trim().min(2, 'Use at least 2 characters').max(120),
  environmentId: idSchema.nullable(),
  severity: severitySchema,
  threshold: z.number().positive(),
  windowSeconds: z.int(),
  minSampleSize: z.int().min(1).max(100_000),
  cooldownSeconds: z.int().min(0).max(86_400),
  enabled: z.boolean(),
  channelIds: z.array(idSchema).max(10),
};

/** Null when the numbers fit the type, otherwise the reason they do not. */
export function findRuleProblem(rule: {
  type: RuleType;
  threshold: number;
  windowSeconds: number;
}): { path: 'threshold' | 'windowSeconds'; message: string } | null {
  const { min, max, windows } = RULE_LIMITS[rule.type];
  if (rule.threshold < min || rule.threshold > max) {
    return { path: 'threshold', message: `Must be between ${min} and ${max}` };
  }
  if (!windows.includes(rule.windowSeconds)) {
    return { path: 'windowSeconds', message: `Must be one of ${windows.join(', ')}` };
  }
  return null;
}

export const createAlertRuleSchema = z
  .strictObject({
    projectId: idSchema,
    type: ruleTypeSchema,
    ...ruleFields,
    environmentId: ruleFields.environmentId.default(null),
    minSampleSize: ruleFields.minSampleSize.default(20),
    cooldownSeconds: ruleFields.cooldownSeconds.default(900),
    enabled: ruleFields.enabled.default(true),
    channelIds: ruleFields.channelIds.default([]),
  })
  .superRefine((rule, ctx) => {
    const problem = findRuleProblem(rule);
    if (problem) ctx.addIssue({ code: 'custom', path: [problem.path], message: problem.message });
  });
export const updateAlertRuleSchema = z.strictObject(ruleFields).partial();

export const alertRuleSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  type: z.string(),
  category: alertCategorySchema,
  ...ruleFields,
});
export type AlertRule = z.infer<typeof alertRuleSchema>;
export const alertRuleListSchema = z.object({ data: z.array(alertRuleSchema) });
export const alertRulesQuerySchema = z.object({ projectId: idSchema });

const oneOrMany = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (value) => (value === undefined ? undefined : [value].flat()),
    z.array(item).optional(),
  );

export const alertsQuerySchema = pageQuerySchema.extend({
  projectId: idSchema.optional(),
  environmentId: idSchema.optional(),
  status: oneOrMany(alertStatusSchema),
  category: oneOrMany(alertCategorySchema),
  severity: oneOrMany(severitySchema),
});

export const alertSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  environmentId: idSchema,
  environmentType: z.string(),
  ruleId: idSchema,
  category: alertCategorySchema,
  severity: severitySchema,
  status: alertStatusSchema,
  title: z.string(),
  reason: z.string(),
  triggeredAt: timestampSchema,
  lastTriggeredAt: timestampSchema,
  acknowledgedAt: timestampSchema.nullable(),
  resolvedAt: timestampSchema.nullable(),
  /** True when the value returned to normal and nobody closed the alert by hand. */
  resolvedAutomatically: z.boolean(),
});
export type Alert = z.infer<typeof alertSchema>;
export const alertPageSchema = pageOf(alertSchema);
export const alertDetailSchema = alertSchema.extend({
  evidence: z.record(z.string(), z.unknown()),
  deliveries: z.array(
    z.object({
      id: idSchema,
      type: z.string(),
      status: z.string(),
      recipient: z.string(),
      createdAt: timestampSchema,
      sentAt: timestampSchema.nullable(),
    }),
  ),
});
export const updateAlertSchema = z.strictObject({ status: z.enum(['ACKNOWLEDGED', 'RESOLVED']) });

/** Webhooks follow in M6. */
export const createChannelSchema = z.strictObject({
  type: z.literal('EMAIL'),
  name: z.string().trim().min(1, 'Enter a name').max(80),
  recipients: z.array(emailSchema).min(1, 'Enter at least one address').max(20),
});
export const updateChannelSchema = createChannelSchema
  .omit({ type: true })
  .extend({ enabled: z.boolean() })
  .partial();
export const channelSchema = z.object({
  id: idSchema,
  type: z.string(),
  name: z.string(),
  recipients: z.array(z.string()),
  enabled: z.boolean(),
});
export type Channel = z.infer<typeof channelSchema>;
export const channelListSchema = z.object({ data: z.array(channelSchema) });

export const notificationSchema = z.object({
  id: idSchema,
  alertId: idSchema.nullable(),
  title: z.string(),
  body: z.string(),
  readAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
});
export const notificationPageSchema = pageOf(notificationSchema).extend({ unread: z.int() });
export const markReadSchema = z.strictObject({
  /** Leave out to mark everything as read. */
  ids: z.array(idSchema).max(100).optional(),
});

export const preferenceSchema = z.strictObject({
  category: alertCategorySchema,
  inApp: z.boolean(),
  email: z.boolean(),
  minSeverity: severitySchema,
});
export type Preference = z.infer<typeof preferenceSchema>;
export const preferencesSchema = z.strictObject({
  data: z
    .array(preferenceSchema)
    .length(ALERT_CATEGORIES.length)
    .refine((items) => new Set(items.map((i) => i.category)).size === items.length, {
      error: 'Each category may appear once',
    }),
});
