import type { AlertRule, EnvironmentType, Prisma, TenantTransaction } from '@sentinelapi/database';
import { createNotifications } from '../notifications/index.js';

/** What a rule found in one check. */
export interface Observation {
  /**
   * - `breached`: over the threshold
   * - `normal`: clearly back to normal
   * - `unclear`: in between, so an open alert stays open and no new one starts
   */
  state: 'breached' | 'normal' | 'unclear';
  /** Plain language: what was seen, and the limit it crossed. */
  reason: string;
  evidence: Prisma.InputJsonObject;
  /** How many normal checks in a row close the alert. */
  checksToRecover: number;
}

interface Subject {
  rule: AlertRule & { channels: { channelId: string }[] };
  environment: { id: string; type: EnvironmentType };
  projectName: string;
  /** Where to look, for the email. */
  url: string;
}

/**
 * Opens, updates or closes the alert of one rule in one environment, and returns the notifications
 * to send. There is at most one live alert per rule and environment; a database index enforces it.
 */
export async function applyObservation(
  tx: TenantTransaction,
  { rule, environment, projectName, url }: Subject,
  observation: Observation,
  at: Date,
): Promise<string[]> {
  const { organizationId } = rule;
  const dedupeKey = `${rule.id}:${environment.id}`;
  const live = await tx.alert.findFirst({ where: { dedupeKey, status: { not: 'RESOLVED' } } });
  const where = `${projectName}, ${environment.type.toLowerCase()}`;
  const notify = (alertId: string, title: string, body: string) =>
    createNotifications(
      tx,
      organizationId,
      {
        alertId,
        category: rule.category,
        severity: rule.severity,
        // Names are chosen by users, so line breaks must not reach the subject of an email.
        title: title.replace(/\s+/g, ' ').slice(0, 200),
        body: `${body}\n\n${url}`.slice(0, 2000),
        channelIds: rule.channels.map((channel) => channel.channelId),
      },
      at,
    );

  if (live) {
    if (observation.state === 'breached') {
      const { reason, evidence } = observation;
      await tx.alert.update({
        where: { id: live.id },
        data: { lastTriggeredAt: at, recoveryCount: 0, reason, evidence },
      });
      return [];
    }
    if (observation.state === 'unclear') {
      await tx.alert.update({ where: { id: live.id }, data: { recoveryCount: 0 } });
      return [];
    }
    const recoveryCount = live.recoveryCount + 1;
    if (recoveryCount < observation.checksToRecover) {
      await tx.alert.update({ where: { id: live.id }, data: { recoveryCount } });
      return [];
    }
    const { count } = await tx.alert.updateMany({
      where: { id: live.id, status: { not: 'RESOLVED' } },
      data: { status: 'RESOLVED', resolvedAt: at, recoveryCount },
    });
    if (count === 0) return [];
    return notify(
      live.id,
      `Resolved: ${rule.name} (${where})`,
      `Back to normal. ${observation.reason}`,
    );
  }

  if (observation.state !== 'breached') return [];
  const quietSince = new Date(at.getTime() - rule.cooldownSeconds * 1000);
  const justClosed = await tx.alert.findFirst({
    where: { dedupeKey, resolvedAt: { gt: quietSince } },
    select: { id: true },
  });
  if (justClosed) return [];

  const { reason, evidence } = observation;
  const title = `${rule.name} (${where})`.slice(0, 200);
  // Two workers can get here together. The index lets one win, and the other gets no row back.
  const [created] = await tx.alert.createManyAndReturn({
    data: [
      {
        organizationId,
        environmentId: environment.id,
        alertRuleId: rule.id,
        category: rule.category,
        severity: rule.severity,
        title,
        reason,
        evidence,
        dedupeKey,
        triggeredAt: at,
        lastTriggeredAt: at,
      },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
  return created ? notify(created.id, title, reason) : [];
}
