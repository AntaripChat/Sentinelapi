import {
  ALERT_CATEGORIES,
  SEVERITIES,
  type AlertCategory,
  type createChannelSchema,
  type PageQuery,
  type Preference,
  type Severity,
  type updateChannelSchema,
} from '@sentinelapi/shared';
import {
  withTenant,
  type NotificationChannel,
  type PrismaClient,
  type TenantContext,
  type TenantTransaction,
} from '@sentinelapi/database';
import { z } from 'zod';
import { notFound } from '../../platform/errors.js';
import type { RateLimiter } from '../../platform/rate-limit.js';
import { cursorFilter, toPage } from '../../platform/pagination.js';
import { recordAudit } from '../audit/index.js';
import type { EmailSender } from '../email/index.js';

const TEST_LIMIT = { scope: 'channel-test:organization', max: 10, windowSeconds: 3600 };
const emailConfigSchema = z.object({ recipients: z.array(z.string()) });

export const recipientsOf = (channel: Pick<NotificationChannel, 'config'>): string[] =>
  emailConfigSchema.safeParse(channel.config).data?.recipients ?? [];

const defaultPreference = (category: AlertCategory): Preference => ({
  category,
  inApp: true,
  email: true,
  minSeverity: 'MEDIUM',
});

/** SEVERITIES is sorted from most to least severe. */
const isAtLeast = (severity: Severity, minimum: Severity) =>
  SEVERITIES.indexOf(severity) <= SEVERITIES.indexOf(minimum);

interface Message {
  alertId: string;
  category: AlertCategory;
  severity: Severity;
  title: string;
  body: string;
  /** Shared channels of the rule. */
  channelIds: string[];
}

/**
 * Writes one row per recipient in the caller's transaction, so an alert is never saved without its
 * notifications. Email rows stay PENDING until a worker has delivered them.
 */
export async function createNotifications(
  tx: TenantTransaction,
  organizationId: string,
  message: Message,
  at: Date,
): Promise<string[]> {
  const { alertId, category, severity, title, body, channelIds } = message;
  const members = await tx.organizationMember.findMany({ select: { userId: true } });
  const preferences = await tx.notificationPreference.findMany({ where: { category } });
  const byUser = new Map(preferences.map((preference) => [preference.userId, preference]));
  const channels = await tx.notificationChannel.findMany({
    where: { id: { in: channelIds }, enabled: true, deletedAt: null },
  });

  const common = { organizationId, alertId, title, body };
  const rows = [
    ...members.flatMap(({ userId }) => {
      const preference = byUser.get(userId) ?? defaultPreference(category);
      if (!isAtLeast(severity, preference.minSeverity)) return [];
      return [
        // Reading the list is the delivery, so nothing is left to send.
        ...(preference.inApp
          ? [{ ...common, userId, type: 'IN_APP' as const, status: 'SENT' as const, sentAt: at }]
          : []),
        ...(preference.email ? [{ ...common, userId, type: 'EMAIL' as const }] : []),
      ];
    }),
    ...channels.map(({ id, type }) => ({ ...common, channelId: id, type })),
  ];
  const created = await tx.notification.createManyAndReturn({
    data: rows,
    select: { id: true, status: true },
  });
  return created.filter((row) => row.status === 'PENDING').map((row) => row.id);
}

interface Dependencies {
  db: PrismaClient;
  email: EmailSender;
  limiter: RateLimiter;
  now: () => Date;
}

export type NotificationsService = ReturnType<typeof createNotificationsService>;

export function createNotificationsService({ db, email, limiter, now }: Dependencies) {
  async function findChannel(tx: TenantTransaction, id: string) {
    const channel = await tx.notificationChannel.findFirst({ where: { id, deletedAt: null } });
    if (!channel) throw notFound();
    return channel;
  }
  const present = (context: TenantContext, channel: NotificationChannel) => ({
    id: channel.id,
    type: channel.type,
    name: channel.name,
    enabled: channel.enabled,
    // Addresses outside the team are nobody's business below the admin role.
    recipients: ['OWNER', 'ADMIN'].includes(context.role) ? recipientsOf(channel) : [],
  });

  return {
    listChannels: (context: TenantContext) =>
      withTenant(db, context, async (tx) => {
        const rows = await tx.notificationChannel.findMany({
          where: { deletedAt: null },
          orderBy: { id: 'asc' },
          take: 100,
        });
        return { data: rows.map((row) => present(context, row)) };
      }),

    createChannel: (context: TenantContext, input: z.infer<typeof createChannelSchema>) =>
      withTenant(db, context, async (tx) => {
        const channel = await tx.notificationChannel.create({
          data: {
            organizationId: context.organizationId,
            type: input.type,
            name: input.name,
            config: { recipients: input.recipients },
          },
        });
        await recordAudit(tx, context, {
          action: 'channel.created',
          targetType: 'channel',
          targetId: channel.id,
          metadata: { name: input.name, type: input.type },
        });
        return present(context, channel);
      }),

    updateChannel: (
      context: TenantContext,
      id: string,
      { recipients, ...fields }: z.infer<typeof updateChannelSchema>,
    ) =>
      withTenant(db, context, async (tx) => {
        await findChannel(tx, id);
        const channel = await tx.notificationChannel.update({
          where: { id },
          data: { ...fields, ...(recipients && { config: { recipients } }) },
        });
        await recordAudit(tx, context, {
          action: 'channel.updated',
          targetType: 'channel',
          targetId: id,
          metadata: fields,
        });
        return present(context, channel);
      }),

    /** The row stays for the alert history; its addresses do not. */
    removeChannel: (context: TenantContext, id: string) =>
      withTenant(db, context, async (tx) => {
        await findChannel(tx, id);
        await tx.notificationChannel.update({
          where: { id },
          data: { deletedAt: now(), enabled: false, config: {} },
        });
        await tx.alertRuleChannel.deleteMany({ where: { channelId: id } });
        await recordAudit(tx, context, {
          action: 'channel.deleted',
          targetType: 'channel',
          targetId: id,
        });
      }),

    async testChannel(context: TenantContext, id: string): Promise<void> {
      const channel = await withTenant(db, context, (tx) => findChannel(tx, id));
      await limiter.consume(TEST_LIMIT, context.organizationId);
      for (const to of recipientsOf(channel)) {
        await email.send({
          to,
          subject: 'SentinelAPI test message',
          text: `This is a test of the channel "${channel.name}". Alerts will arrive here.`,
        });
      }
    },

    list: (context: TenantContext, { limit, cursor }: PageQuery) =>
      withTenant(db, context, async (tx) => {
        const mine = { userId: context.userId, type: 'IN_APP' as const };
        const rows = await tx.notification.findMany({
          where: { ...mine, ...cursorFilter(cursor) },
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        const unread = await tx.notification.count({ where: { ...mine, readAt: null } });
        const page = toPage(rows, limit, (row) => ({
          id: row.id,
          alertId: row.alertId,
          title: row.title,
          body: row.body,
          readAt: row.readAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        }));
        return { ...page, unread };
      }),

    markRead: (context: TenantContext, ids: string[] | undefined) =>
      withTenant(db, context, async (tx) => {
        await tx.notification.updateMany({
          where: { userId: context.userId, readAt: null, ...(ids && { id: { in: ids } }) },
          data: { readAt: now() },
        });
      }),

    getPreferences: (context: TenantContext) =>
      withTenant(db, context, async (tx) => {
        const rows = await tx.notificationPreference.findMany({
          where: { userId: context.userId },
        });
        return {
          data: ALERT_CATEGORIES.map((category) => {
            const row = rows.find((candidate) => candidate.category === category);
            if (!row) return defaultPreference(category);
            const { inApp, email: byEmail, minSeverity } = row;
            return { category, inApp, email: byEmail, minSeverity };
          }),
        };
      }),

    setPreferences: (context: TenantContext, preferences: Preference[]) =>
      withTenant(db, context, async (tx) => {
        const { organizationId, userId } = context;
        await tx.notificationPreference.deleteMany({ where: { userId } });
        await tx.notificationPreference.createMany({
          data: preferences.map((preference) => ({ ...preference, organizationId, userId })),
        });
        return { data: preferences };
      }),
  };
}
