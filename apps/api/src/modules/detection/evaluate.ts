import { TenantScope, withTenant, type PrismaClient } from '@sentinelapi/database';
import type { EnvironmentRef } from '@sentinelapi/database/system';
import { applyObservation } from '../alerts/index.js';
import { EVALUATORS } from './rules.js';

/**
 * Checks every rule of one environment, and returns the notifications that now need sending.
 * Saving the alert and its notifications is one transaction per rule, so one failing rule does not
 * hide the others.
 */
export async function evaluateEnvironment(
  db: PrismaClient,
  { organizationId, environmentId }: EnvironmentRef,
  appUrl: string,
  now: Date,
): Promise<{ notificationIds: string[]; errors: unknown[] }> {
  const scope = TenantScope.forJob(organizationId);
  const context = await withTenant(db, scope, async (tx) => {
    const environment = await tx.environment.findFirst({
      where: { id: environmentId, project: { deletedAt: null } },
      include: { project: { include: { organization: { select: { slug: true } } } } },
    });
    if (!environment) return null;
    const rules = await tx.alertRule.findMany({
      where: {
        projectId: environment.projectId,
        enabled: true,
        deletedAt: null,
        OR: [{ environmentId: null }, { environmentId }],
      },
      include: { channels: { select: { channelId: true } } },
    });
    return { environment, rules };
  });
  const notificationIds: string[] = [];
  const errors: unknown[] = [];
  if (!context) return { notificationIds, errors };

  const { environment, rules } = context;
  const { project } = environment;
  const url = new URL(`/o/${project.organization.slug}/p/${project.slug}/alerts`, appUrl).href;
  for (const rule of rules) {
    const evaluate = EVALUATORS[rule.type];
    if (!evaluate) continue;
    try {
      notificationIds.push(
        ...(await withTenant(db, scope, async (tx) => {
          const observation = await evaluate({ tx, rule, environmentId, now });
          if (!observation) return [];
          const subject = { rule, environment, projectName: project.name, url };
          return applyObservation(tx, subject, observation, now);
        })),
      );
    } catch (error) {
      errors.push(error);
    }
  }
  return { notificationIds, errors };
}
