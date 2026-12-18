/**
 * Cross-tenant operations. These run as `sentinel_system`, which bypasses row-level security,
 * so everything here needs a careful review. Lint allows importing this file only where listed
 * in eslint.config.js.
 */
import { createClient, ping, type DatabaseOptions } from './client.js';
import { Prisma, type EnvironmentType, type OrgRole } from './generated/client.js';
import { sumHistograms } from './histogram-sql.js';
import type { Membership } from './tenant.js';

const DAY_MS = 86_400_000;

export interface UserOrganization {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  role: OrgRole;
}

export interface PendingInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: OrgRole;
  inviterRole: OrgRole | null;
}

export interface ApiKeyRecord {
  id: string;
  organizationId: string;
  environmentId: string;
  environmentType: EnvironmentType;
  monitoringEnabled: boolean;
  secretHash: Uint8Array;
}

export interface EnvironmentRef {
  organizationId: string;
  environmentId: string;
}

const DELETE_BATCH = 5_000;

export type SystemDatabase = ReturnType<typeof createSystemDatabase>;

export function createSystemDatabase(options: DatabaseOptions) {
  const client = createClient(options);
  return {
    /** Null when the user is not a member, or the organization was deleted. */
    findMembership(organizationId: string, userId: string): Promise<Membership | null> {
      return client.organizationMember.findFirst({
        where: { organizationId, userId, organization: { deletedAt: null } },
        select: { organizationId: true, userId: true, role: true },
      });
    },

    async listOrganizations(userId: string): Promise<UserOrganization[]> {
      const rows = await client.organizationMember.findMany({
        where: { userId, organization: { deletedAt: null } },
        select: {
          role: true,
          organization: { select: { id: true, name: true, slug: true, createdAt: true } },
        },
        orderBy: { organization: { name: 'asc' } },
      });
      return rows.map(({ role, organization }) => ({ ...organization, role }));
    },

    /** Looks up a usable invitation. The organization is unknown until the token is found. */
    async findPendingInvitation(
      tokenHash: Uint8Array<ArrayBuffer>,
      now: Date,
    ): Promise<PendingInvitation | null> {
      const invitation = await client.invitation.findFirst({
        where: {
          tokenHash,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
          organization: { deletedAt: null },
        },
        select: { id: true, organizationId: true, email: true, role: true, invitedById: true },
      });
      if (!invitation) return null;
      const { invitedById, ...rest } = invitation;
      const inviter = await client.organizationMember.findFirst({
        where: { organizationId: invitation.organizationId, userId: invitedById },
        select: { role: true },
      });
      return { ...rest, inviterRole: inviter?.role ?? null };
    },

    /** Leaves every organization, for account deletion. Refuses while the user owns one. */
    leaveAllOrganizations(userId: string): Promise<{ ownsOrganization: boolean }> {
      return client.$transaction(async (tx) => {
        const owned = await tx.organizationMember.count({
          where: { userId, role: 'OWNER', organization: { deletedAt: null } },
        });
        if (owned > 0) return { ownsOrganization: true };
        await tx.organizationMember.deleteMany({ where: { userId } });
        return { ownsOrganization: false };
      });
    },

    /** Null for an unknown, revoked or expired key, or one of a deleted project. */
    async findApiKey(prefix: string, now: Date): Promise<ApiKeyRecord | null> {
      const key = await client.aPIKey.findFirst({
        where: {
          prefix,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          environment: { project: { deletedAt: null, organization: { deletedAt: null } } },
        },
        include: { environment: { select: { type: true, monitoringEnabled: true } } },
      });
      return (
        key && {
          id: key.id,
          organizationId: key.organizationId,
          environmentId: key.environmentId,
          environmentType: key.environment.type,
          monitoringEnabled: key.environment.monitoringEnabled,
          secretHash: key.secretHash,
        }
      );
    },

    /**
     * Recalculates hour rows from minute rows, or day rows from hour rows, since `from`.
     * Rows are replaced and not added to, so running it twice changes nothing.
     */
    async rollUp(target: 'HOUR' | 'DAY', from: Date): Promise<number> {
      const [source, unit] = target === 'HOUR' ? ['MINUTE', 'hour'] : ['HOUR', 'day'];
      return client.$executeRaw`
        INSERT INTO "EndpointMetric" ("organizationId", "environmentId", "endpointId", granularity,
          "bucketStart", "requestCount", "count2xx", "count3xx", "count4xx", "count5xx",
          "abortedCount", "authFailureCount", "rateLimitedCount", "durationSumMs", "durationMaxMs",
          "latencyBuckets")
        SELECT "organizationId", "environmentId", "endpointId", ${target}::"MetricGranularity",
          date_trunc(${unit}, "bucketStart", 'UTC') AS bucket, sum("requestCount"), sum("count2xx"),
          sum("count3xx"), sum("count4xx"), sum("count5xx"), sum("abortedCount"),
          sum("authFailureCount"), sum("rateLimitedCount"), sum("durationSumMs"),
          max("durationMaxMs"), ${sumHistograms}
        FROM "EndpointMetric"
        WHERE granularity = ${source}::"MetricGranularity"
          AND "bucketStart" >= date_trunc(${unit}, ${from}::timestamptz, 'UTC')
        GROUP BY "organizationId", "environmentId", "endpointId", bucket
        ORDER BY "endpointId", bucket
        ON CONFLICT ("endpointId", granularity, "bucketStart") DO UPDATE SET
          "requestCount" = excluded."requestCount", "count2xx" = excluded."count2xx",
          "count3xx" = excluded."count3xx", "count4xx" = excluded."count4xx",
          "count5xx" = excluded."count5xx", "abortedCount" = excluded."abortedCount",
          "authFailureCount" = excluded."authFailureCount",
          "rateLimitedCount" = excluded."rateLimitedCount",
          "durationSumMs" = excluded."durationSumMs", "durationMaxMs" = excluded."durationMaxMs",
          "latencyBuckets" = excluded."latencyBuckets"`;
    },

    /** Drops whole days of raw events. Much faster than deleting rows. */
    async dropEventPartitionsBefore(firstKeptDay: Date): Promise<string[]> {
      const rows = await client.$queryRaw<{ name: string }[]>`
        SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        WHERE i.inhparent = 'public."MonitoringEvent"'::regclass ORDER BY 1`;
      const limit = `event_${firstKeptDay.toISOString().slice(0, 10).replaceAll('-', '')}`;
      const expired = rows.map((row) => row.name).filter((name) => name < limit);
      for (const name of expired) {
        const day = name.replace(/^event_(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
        await client.$executeRaw`SELECT drop_event_partition(${day}::date)`;
      }
      return expired;
    },

    /** Deletes what has passed its retention time, in small steps so nothing is locked for long. */
    async deleteExpired(now: Date): Promise<Record<string, number>> {
      const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
      const targets: Record<string, [table: string, condition: Prisma.Sql]> = {
        shortLivedEvents: [
          'MonitoringEvent',
          Prisma.sql`"environmentId" IN (SELECT id FROM "Environment" WHERE "rawRetentionDays" < 7)
            AND "occurredAt" < ${now}::timestamptz - make_interval(days => (
              SELECT "rawRetentionDays"::int FROM "Environment" e WHERE e.id = "environmentId"))`,
        ],
        minuteMetrics: [
          'EndpointMetric',
          Prisma.sql`granularity = 'MINUTE' AND "bucketStart" < ${before(3)}`,
        ],
        hourMetrics: [
          'EndpointMetric',
          Prisma.sql`granularity = 'HOUR' AND "bucketStart" < ${before(90)}`,
        ],
        dayMetrics: [
          'EndpointMetric',
          Prisma.sql`granularity = 'DAY' AND "bucketStart" < ${before(396)}`,
        ],
        batches: ['IngestionBatch', Prisma.sql`"processedAt" < ${before(2)}`],
        uptimeChecks: ['UptimeCheck', Prisma.sql`"checkedAt" < ${before(90)}`],
        alerts: ['Alert', Prisma.sql`"resolvedAt" < ${before(396)}`],
        notifications: ['Notification', Prisma.sql`"createdAt" < ${before(396)}`],
        auditLogs: ['AuditLog', Prisma.sql`"createdAt" < ${before(396)}`],
        sessions: [
          'Session',
          Prisma.sql`"expiresAt" < ${before(30)} OR "revokedAt" < ${before(30)}`,
        ],
        oneTimeTokens: ['VerificationToken', Prisma.sql`"expiresAt" < ${before(30)}`],
        invitations: ['Invitation', Prisma.sql`"expiresAt" < ${before(30)}`],
      };
      const deleted: Record<string, number> = {};
      for (const [name, [table, condition]] of Object.entries(targets)) {
        // The table names are the constants above, never input.
        const quoted = Prisma.raw(`"${table}"`);
        let total = 0;
        for (let count = DELETE_BATCH; count === DELETE_BATCH; total += count) {
          // tableoid is needed because ctid alone is not unique across partitions.
          count = await client.$executeRaw`
            DELETE FROM ${quoted} WHERE (tableoid, ctid) IN (
              SELECT tableoid, ctid FROM ${quoted} WHERE ${condition} LIMIT ${DELETE_BATCH})`;
        }
        deleted[name] = total;
      }
      return deleted;
    },

    /** Erases organizations and projects that were deleted before the given time. */
    async purgeDeleted(deletedBefore: Date): Promise<{ organizations: number; projects: number }> {
      const gone = { deletedAt: { lt: deletedBefore } };
      const environments = await client.environment.findMany({
        where: { project: { OR: [gone, { organization: gone }] } },
        select: { id: true },
      });
      // Raw events have no foreign key, so they do not go away by themselves.
      await client.monitoringEvent.deleteMany({
        where: { environmentId: { in: environments.map((environment) => environment.id) } },
      });
      const projects = await client.project.deleteMany({ where: gone });
      const organizations = await client.organization.deleteMany({ where: gone });
      return { organizations: organizations.count, projects: projects.count };
    },

    /** Verified targets whose interval ends in this minute. */
    async listDueTargets(minute: Date): Promise<EnvironmentRef[]> {
      const minuteNumber = Math.floor(minute.getTime() / 60_000);
      return client.$queryRaw<EnvironmentRef[]>`
        SELECT t."organizationId", t."environmentId"
        FROM "MonitoredTarget" t
        JOIN "Environment" e ON e.id = t."environmentId"
        JOIN "Project" p ON p.id = e."projectId"
        JOIN "Organization" o ON o.id = p."organizationId"
        WHERE t."uptimeEnabled" AND t."verifiedAt" IS NOT NULL AND e."monitoringEnabled"
          AND p."deletedAt" IS NULL AND o."deletedAt" IS NULL
          AND ${minuteNumber}::bigint % greatest(1, t."checkIntervalSeconds" / 60) = 0`;
    },

    /**
     * Environments where a rule could change something: data arrived in the last two hours, uptime
     * is being checked, or an alert is still open.
     */
    async listEnvironmentsToEvaluate(now: Date): Promise<EnvironmentRef[]> {
      const recently = new Date(now.getTime() - 2 * 3_600_000);
      const rows = await client.environment.findMany({
        where: {
          project: { deletedAt: null, organization: { deletedAt: null } },
          OR: [
            { lastSeenAt: { gt: recently } },
            { monitoredTarget: { uptimeEnabled: true, verifiedAt: { not: null } } },
            { alerts: { some: { status: { not: 'RESOLVED' } } } },
          ],
        },
        select: { id: true, organizationId: true },
      });
      return rows.map(({ id, organizationId }) => ({ environmentId: id, organizationId }));
    },

    /** Deliveries that were saved, but whose job was lost before it reached the queue. */
    async listWaitingNotifications(
      createdBefore: Date,
    ): Promise<{ organizationId: string; ids: string[] }[]> {
      const rows = await client.notification.findMany({
        where: { status: 'PENDING', createdAt: { lt: createdBefore } },
        select: { id: true, organizationId: true },
        orderBy: { createdAt: 'asc' },
        take: 1_000,
      });
      const groups = Map.groupBy(rows, (row) => row.organizationId);
      return [...groups].map(([organizationId, group]) => ({
        organizationId,
        ids: group.map((row) => row.id),
      }));
    },

    /** Environments with something to scan this week, whose daily scan is on. */
    async listEnvironmentsToScan(now: Date): Promise<(EnvironmentRef & { safeChecks: boolean })[]> {
      const since = new Date(now.getTime() - 7 * DAY_MS);
      const rows = await client.environment.findMany({
        where: {
          scanSchedule: 'daily',
          project: { deletedAt: null, organization: { deletedAt: null } },
          OR: [
            { postureSnapshots: { some: { lastSeenAt: { gte: since } } } },
            { apiSpecs: { some: {} } },
          ],
        },
        select: {
          id: true,
          organizationId: true,
          monitoredTarget: { select: { verifiedAt: true, safeChecksEnabled: true } },
        },
      });
      return rows.map((row) => ({
        environmentId: row.id,
        organizationId: row.organizationId,
        safeChecks: Boolean(
          row.monitoredTarget?.verifiedAt && row.monitoredTarget.safeChecksEnabled,
        ),
      }));
    },

    /** Proof of control is repeated every week. */
    async listTargetsToVerifyAgain(now: Date): Promise<EnvironmentRef[]> {
      return client.monitoredTarget.findMany({
        where: { verifiedAt: { lt: new Date(now.getTime() - 7 * DAY_MS) } },
        select: { organizationId: true, environmentId: true },
      });
    },

    /** Makes sure raw events from yesterday until `daysAhead` days from now can be stored (UTC). */
    async ensureEventPartitions(now: Date, daysAhead: number): Promise<string[]> {
      const days = Array.from({ length: daysAhead + 2 }, (_, i) =>
        new Date(now.getTime() + (i - 1) * DAY_MS).toISOString().slice(0, 10),
      );
      for (const day of days) {
        await client.$executeRaw`SELECT create_event_partition(${day}::date)`;
      }
      return days;
    },

    ping: () => ping(client),
    close: () => client.$disconnect(),
  };
}
