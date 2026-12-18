import {
  findRuleProblem,
  RULE_CATEGORY,
  ruleTypeSchema,
  type alertsQuerySchema,
  type createAlertRuleSchema,
  type updateAlertRuleSchema,
} from '@sentinelapi/shared';
import {
  withTenant,
  type Alert,
  type AlertRule,
  type AlertRuleChannel,
  type EnvironmentType,
  type PrismaClient,
  type TenantContext,
  type TenantTransaction,
} from '@sentinelapi/database';
import type { z } from 'zod';
import { AppError, notFound } from '../../platform/errors.js';
import { cursorFilter, toPage } from '../../platform/pagination.js';
import { recordAudit } from '../audit/index.js';

export type AlertsService = ReturnType<typeof createAlertsService>;

const withEnvironment = {
  environment: { select: { type: true, projectId: true } },
} as const;

export function createAlertsService({ db, now }: { db: PrismaClient; now: () => Date }) {
  async function findRule(tx: TenantTransaction, id: string) {
    const rule = await tx.alertRule.findFirst({
      where: { id, deletedAt: null, project: { deletedAt: null } },
      include: { channels: true },
    });
    if (!rule) throw notFound();
    return rule;
  }

  /** The foreign keys would refuse a foreign ID too, but with an internal error. */
  async function assertReferences(
    tx: TenantTransaction,
    projectId: string,
    refs: { environmentId?: string | null | undefined; channelIds?: string[] | undefined },
  ) {
    if (refs.environmentId) {
      const where = { id: refs.environmentId, projectId };
      if (!(await tx.environment.findFirst({ where, select: { id: true } }))) throw notFound();
    }
    const channelIds = [...new Set(refs.channelIds ?? [])];
    const found = await tx.notificationChannel.count({
      where: { id: { in: channelIds }, deletedAt: null },
    });
    if (found !== channelIds.length) throw notFound();
  }

  async function setChannels(
    tx: TenantTransaction,
    context: TenantContext,
    alertRuleId: string,
    channelIds: string[],
  ) {
    await tx.alertRuleChannel.deleteMany({ where: { alertRuleId } });
    await tx.alertRuleChannel.createMany({
      data: [...new Set(channelIds)].map((channelId) => ({
        alertRuleId,
        channelId,
        organizationId: context.organizationId,
      })),
    });
  }

  return {
    listRules: (context: TenantContext, projectId: string) =>
      withTenant(db, context, async (tx) => {
        const project = await tx.project.findFirst({ where: { id: projectId, deletedAt: null } });
        if (!project) throw notFound();
        const rules = await tx.alertRule.findMany({
          where: { projectId, deletedAt: null },
          include: { channels: true },
          orderBy: { id: 'asc' },
          take: 100,
        });
        return { data: rules.map(presentRule) };
      }),

    createRule: (context: TenantContext, input: z.infer<typeof createAlertRuleSchema>) =>
      withTenant(db, context, async (tx) => {
        const { channelIds, ...fields } = input;
        const project = await tx.project.findFirst({
          where: { id: input.projectId, deletedAt: null },
        });
        if (!project) throw notFound();
        await assertReferences(tx, input.projectId, input);
        const rule = await tx.alertRule.create({
          data: {
            ...fields,
            category: RULE_CATEGORY[input.type],
            organizationId: context.organizationId,
            createdById: context.userId,
          },
        });
        await setChannels(tx, context, rule.id, channelIds);
        await recordAudit(tx, context, {
          action: 'alert_rule.created',
          targetType: 'alert_rule',
          targetId: rule.id,
          metadata: { name: rule.name, type: rule.type },
        });
        return presentRule(await findRule(tx, rule.id));
      }),

    updateRule: (
      context: TenantContext,
      id: string,
      { channelIds, ...fields }: z.infer<typeof updateAlertRuleSchema>,
    ) =>
      withTenant(db, context, async (tx) => {
        const rule = await findRule(tx, id);
        await assertReferences(tx, rule.projectId, { ...fields, channelIds });
        const type = ruleTypeSchema.safeParse(rule.type);
        const problem = type.success && findRuleProblem({ ...rule, ...fields, type: type.data });
        if (problem) {
          throw new AppError(400, 'VALIDATION_FAILED', `${problem.path}: ${problem.message}`);
        }
        await tx.alertRule.update({ where: { id }, data: fields });
        if (channelIds) await setChannels(tx, context, id, channelIds);
        await recordAudit(tx, context, {
          action: 'alert_rule.updated',
          targetType: 'alert_rule',
          targetId: id,
          metadata: fields,
        });
        return presentRule(await findRule(tx, id));
      }),

    /** Also closes its alerts, because nothing would ever check them again. */
    removeRule: (context: TenantContext, id: string) =>
      withTenant(db, context, async (tx) => {
        await findRule(tx, id);
        await tx.alertRule.update({ where: { id }, data: { deletedAt: now(), enabled: false } });
        await tx.alert.updateMany({
          where: { alertRuleId: id, status: { not: 'RESOLVED' } },
          data: { status: 'RESOLVED', resolvedAt: now(), resolvedById: context.userId },
        });
        await recordAudit(tx, context, {
          action: 'alert_rule.deleted',
          targetType: 'alert_rule',
          targetId: id,
        });
      }),

    list: (context: TenantContext, query: z.infer<typeof alertsQuerySchema>) =>
      withTenant(db, context, async (tx) => {
        const { limit, cursor, projectId, environmentId, status, category, severity } = query;
        const rows = await tx.alert.findMany({
          where: {
            ...cursorFilter(cursor),
            environment: { project: { deletedAt: null, ...(projectId && { id: projectId }) } },
            ...(environmentId && { environmentId }),
            ...(status && { status: { in: status } }),
            ...(category && { category: { in: category } }),
            ...(severity && { severity: { in: severity } }),
          },
          include: withEnvironment,
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        return toPage(rows, limit, presentAlert);
      }),

    get: (context: TenantContext, id: string) =>
      withTenant(db, context, async (tx) => {
        const alert = await tx.alert.findFirst({
          where: { id, environment: { project: { deletedAt: null } } },
          include: {
            ...withEnvironment,
            notifications: {
              include: { user: { select: { name: true } }, channel: { select: { name: true } } },
              orderBy: { id: 'asc' },
              take: 100,
            },
          },
        });
        if (!alert) throw notFound();
        return {
          ...presentAlert(alert),
          evidence: alert.evidence as Record<string, unknown>,
          deliveries: alert.notifications.map((row) => ({
            id: row.id,
            type: row.type,
            status: row.status,
            recipient: row.user?.name ?? row.channel?.name ?? 'Deleted',
            createdAt: row.createdAt.toISOString(),
            sentAt: row.sentAt?.toISOString() ?? null,
          })),
        };
      }),

    updateStatus: (context: TenantContext, id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') =>
      withTenant(db, context, async (tx) => {
        const at = now();
        const alert = await tx.alert.findFirst({
          where: { id, environment: { project: { deletedAt: null } } },
        });
        if (!alert) throw notFound();
        const { count } = await tx.alert.updateMany({
          where:
            status === 'RESOLVED' ? { id, status: { not: 'RESOLVED' } } : { id, status: 'OPEN' },
          data:
            status === 'RESOLVED'
              ? { status, resolvedAt: at, resolvedById: context.userId }
              : { status, acknowledgedAt: at, acknowledgedById: context.userId },
        });
        if (count === 0) {
          throw new AppError(
            409,
            'CONFLICT',
            `This alert is already ${alert.status.toLowerCase()}`,
          );
        }
        await recordAudit(tx, context, {
          action: `alert.${status.toLowerCase()}`,
          targetType: 'alert',
          targetId: id,
        });
        return presentAlert(
          await tx.alert.findUniqueOrThrow({ where: { id }, include: withEnvironment }),
        );
      }),
  };
}

/** Open health alerts, for the status shown on the dashboard. */
export async function openHealthAlerts(tx: TenantTransaction, environmentIds: string[]) {
  const alerts = await tx.alert.findMany({
    where: {
      environmentId: { in: environmentIds },
      category: { in: ['HEALTH', 'SECURITY'] },
      status: { not: 'RESOLVED' },
    },
    select: { environmentId: true, alertRule: { select: { type: true } } },
  });
  const result = new Map<string, { count: number; down: boolean }>();
  for (const { environmentId, alertRule } of alerts) {
    const entry = result.get(environmentId) ?? { count: 0, down: false };
    entry.count += 1;
    entry.down ||= alertRule.type === 'DOWNTIME';
    result.set(environmentId, entry);
  }
  return result;
}

const presentRule = (rule: AlertRule & { channels: AlertRuleChannel[] }) => ({
  id: rule.id,
  projectId: rule.projectId,
  environmentId: rule.environmentId,
  name: rule.name,
  type: rule.type,
  category: rule.category,
  severity: rule.severity,
  threshold: rule.threshold,
  windowSeconds: rule.windowSeconds,
  minSampleSize: rule.minSampleSize,
  cooldownSeconds: rule.cooldownSeconds,
  enabled: rule.enabled,
  channelIds: rule.channels.map((channel) => channel.channelId),
});

const presentAlert = (
  alert: Alert & { environment: { type: EnvironmentType; projectId: string } },
) => ({
  id: alert.id,
  projectId: alert.environment.projectId,
  environmentId: alert.environmentId,
  environmentType: alert.environment.type,
  ruleId: alert.alertRuleId,
  category: alert.category,
  severity: alert.severity,
  status: alert.status,
  title: alert.title,
  reason: alert.reason,
  triggeredAt: alert.triggeredAt.toISOString(),
  lastTriggeredAt: alert.lastTriggeredAt.toISOString(),
  acknowledgedAt: alert.acknowledgedAt?.toISOString() ?? null,
  resolvedAt: alert.resolvedAt?.toISOString() ?? null,
  resolvedAutomatically: alert.resolvedAt !== null && alert.resolvedById === null,
});
