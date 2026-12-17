import type { MetricsQuery, eventsQuerySchema, HealthState } from '@sentinelapi/shared';
import {
  withTenant,
  type Endpoint,
  type PrismaClient,
  type TenantContext,
  type TenantTransaction,
} from '@sentinelapi/database';
import { z } from 'zod';
import { AppError, notFound } from '../../platform/errors.js';
import {
  chooseResolution,
  combine,
  floorTo,
  queryByEndpoint,
  queryByTime,
  queryTotals,
  summarize,
} from './metrics.js';

const DAY_MS = 86_400_000;
/** The SDK reports at least once a minute, so this means several reports in a row are missing. */
const SILENT_AFTER_MS = 5 * 60_000;

export interface HealthSignals {
  /** Open health alerts per environment, and whether one of them is a downtime alert. */
  openAlerts(
    tx: TenantTransaction,
    environmentIds: string[],
  ): Promise<Map<string, { count: number; down: boolean }>>;
  uptimeSince(
    tx: TenantTransaction,
    environmentIds: string[],
    since: Date,
  ): Promise<Map<string, number>>;
}

interface Dependencies {
  db: PrismaClient;
  signals: HealthSignals;
  now: () => Date;
}

export type MonitoringService = ReturnType<typeof createMonitoringService>;

const eventCursorSchema = z.tuple([z.iso.datetime(), z.uuid()]);

/** Events are sorted by the time they happened, which their ID does not tell. */
function decodeEventCursor(cursor: string): [Date, string] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const [at, id] = eventCursorSchema.parse(value);
    return [new Date(at), id];
  } catch {
    throw new AppError(400, 'INVALID_CURSOR', 'The cursor is not valid');
  }
}

export function createMonitoringService({ db, signals, now }: Dependencies) {
  async function assertEnvironment(tx: TenantTransaction, projectId: string, id: string) {
    const found = await tx.environment.findFirst({
      where: { id, projectId, project: { deletedAt: null } },
      select: { id: true },
    });
    if (!found) throw notFound();
  }

  async function findEndpoint(tx: TenantTransaction, id: string): Promise<Endpoint> {
    const endpoint = await tx.endpoint.findFirst({
      where: { id, environment: { project: { deletedAt: null } } },
    });
    if (!endpoint) throw notFound();
    return endpoint;
  }

  return {
    async metrics(context: TenantContext, projectId: string, query: MetricsQuery) {
      const from = new Date(query.from);
      const to = new Date(query.to);
      const resolution = chooseResolution(from, to, now());
      const { organizationId } = context;
      const { environmentId, endpointId } = query;
      const rows = await withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, projectId, environmentId);
        const filter = { organizationId, environmentId, endpointId, from, to, resolution };
        return queryByTime(tx, filter);
      });
      return {
        resolutionSeconds: resolution.seconds,
        totals: summarize(combine(rows)),
        series: rows.map((row) => ({
          at: row.at.toISOString(),
          ...summarize(row),
          status: {
            '2xx': row.count2xx,
            '3xx': row.count3xx,
            '4xx': row.count4xx,
            '5xx': row.count5xx,
            aborted: row.aborted,
          },
        })),
      };
    },

    /** All endpoints at once: there are at most 1,000 per environment, and the table sorts them. */
    endpoints: (
      context: TenantContext,
      projectId: string,
      query: { environmentId: string; from: string; to: string },
    ) =>
      withTenant(db, context, async (tx) => {
        const { environmentId } = query;
        await assertEnvironment(tx, projectId, environmentId);
        const endpoints = await tx.endpoint.findMany({ where: { environmentId } });
        const from = new Date(query.from);
        const to = new Date(query.to);
        const rows = await queryByEndpoint(tx, {
          organizationId: context.organizationId,
          environmentId,
          from,
          to,
          resolution: chooseResolution(from, to, now()),
        });
        const byId = new Map(rows.map((row) => [row.endpointId, row]));
        return {
          data: endpoints
            .map((endpoint) => ({
              ...presentEndpoint(endpoint),
              ...summarize(combine([byId.get(endpoint.id) ?? []].flat())),
            }))
            .toSorted((a, b) => b.requests - a.requests),
        };
      }),

    endpoint: (context: TenantContext, id: string) =>
      withTenant(db, context, async (tx) => presentEndpoint(await findEndpoint(tx, id))),

    updateEndpoint: (context: TenantContext, id: string, isSensitive: boolean) =>
      withTenant(db, context, async (tx) => {
        await findEndpoint(tx, id);
        return presentEndpoint(await tx.endpoint.update({ where: { id }, data: { isSensitive } }));
      }),

    events: (context: TenantContext, projectId: string, query: z.infer<typeof eventsQuerySchema>) =>
      withTenant(db, context, async (tx) => {
        const { environmentId, endpointId, failedOnly, limit, cursor } = query;
        await assertEnvironment(tx, projectId, environmentId);
        const [at, id] = cursor ? decodeEventCursor(cursor) : [];
        const rows = await tx.monitoringEvent.findMany({
          where: {
            environmentId,
            ...(endpointId && { endpointId }),
            AND: [
              failedOnly
                ? { OR: [{ statusCode: { gte: 500 } }, { errorCategory: 'ABORTED' }] }
                : {},
              at && id
                ? { OR: [{ occurredAt: { lt: at } }, { occurredAt: at, id: { lt: id } }] }
                : {},
            ],
          },
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
        });
        const visible = rows.slice(0, limit);
        const endpoints = await tx.endpoint.findMany({
          where: { id: { in: [...new Set(visible.map((row) => row.endpointId))] } },
          select: { id: true, method: true, route: true },
        });
        const byId = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
        const last = visible.at(-1);
        const hasMore = rows.length > limit;
        const nextCursor =
          hasMore && last
            ? Buffer.from(JSON.stringify([last.occurredAt, last.id])).toString('base64url')
            : null;
        return {
          data: visible.map((row) => ({
            id: row.id,
            occurredAt: row.occurredAt.toISOString(),
            method: byId.get(row.endpointId)?.method ?? '?',
            route: byId.get(row.endpointId)?.route ?? '?',
            status: row.statusCode,
            durationMs: Number(row.durationMs.toFixed(2)),
            errorCategory: row.errorCategory,
            correlationId: row.correlationId,
          })),
          page: { hasMore, nextCursor },
        };
      }),

    health: (context: TenantContext, projectId: string) =>
      withTenant(db, context, async (tx) => {
        const environments = await tx.environment.findMany({
          where: { projectId, project: { deletedAt: null } },
          orderBy: { type: 'asc' },
        });
        if (environments.length === 0) throw notFound();
        const at = now();
        const since = new Date(at.getTime() - DAY_MS);
        const ids = environments.map((environment) => environment.id);
        const alerts = await signals.openAlerts(tx, ids);
        const uptime = await signals.uptimeSince(tx, ids, since);

        const data = [];
        for (const environment of environments) {
          const totals = await queryTotals(tx, {
            organizationId: context.organizationId,
            environmentId: environment.id,
            from: since,
            to: at,
            granularity: 'MINUTE',
          });
          const open = alerts.get(environment.id);
          data.push({
            environmentId: environment.id,
            type: environment.type,
            state: healthState(environment.lastSeenAt, open, at),
            lastSeenAt: environment.lastSeenAt?.toISOString() ?? null,
            openAlerts: open?.count ?? 0,
            summary: summarize(totals),
            uptime: uptime.get(environment.id) ?? null,
          });
        }
        return { data };
      }),

    usage: (context: TenantContext) =>
      withTenant(db, context, async (tx) => {
        const at = now();
        const periodStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
        const used = await tx.usageRecord.aggregate({
          where: { metric: 'EVENTS_INGESTED', day: { gte: periodStart } },
          _sum: { quantity: true },
        });
        const { monthlyEventLimit } = await tx.subscription.findFirstOrThrow();
        return {
          periodStart: floorTo(periodStart, 86_400).toISOString(),
          eventsIngested: Number(used._sum.quantity ?? 0),
          monthlyEventLimit,
        };
      }),
  };
}

function healthState(
  lastSeenAt: Date | null,
  open: { count: number; down: boolean } | undefined,
  at: Date,
): HealthState {
  if (open?.down) return 'DOWN';
  if (open && open.count > 0) return 'DEGRADED';
  if (!lastSeenAt) return 'NO_DATA';
  return at.getTime() - lastSeenAt.getTime() > SILENT_AFTER_MS ? 'SILENT' : 'HEALTHY';
}

const presentEndpoint = (row: Endpoint) => ({
  id: row.id,
  environmentId: row.environmentId,
  method: row.method,
  route: row.route,
  isSensitive: row.isSensitive,
  firstSeenAt: row.firstSeenAt.toISOString(),
  lastSeenAt: row.lastSeenAt.toISOString(),
});
