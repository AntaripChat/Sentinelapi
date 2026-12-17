import {
  TenantScope,
  withTenant,
  type PrismaClient,
  type TenantTransaction,
} from '@sentinelapi/database';
import type { IngestedEvent } from '@sentinelapi/shared';
import { bucketIndex, emptyHistogram } from '../../platform/histogram.js';
import { recordUsage } from '../usage/index.js';
import type { IngestJob } from './ingest-queue.js';

/** Invented route names cannot fill the database: everything beyond this shares one endpoint. */
export const MAX_ENDPOINTS = 1_000;
const OVERFLOW = { method: '*', route: '__other__' };

const MINUTE_MS = 60_000;

interface MinuteRow {
  endpointId: string;
  bucketStart: string;
  requestCount: number;
  count2xx: number;
  count3xx: number;
  count4xx: number;
  count5xx: number;
  abortedCount: number;
  authFailureCount: number;
  rateLimitedCount: number;
  durationSumMs: number;
  durationMaxMs: number;
  latencyBuckets: number[];
}

const nameOf = (endpoint: { method: string; route: string }) =>
  `${endpoint.method} ${endpoint.route}`;

async function resolveEndpoints(
  tx: TenantTransaction,
  job: IngestJob,
  seenAt: Date,
): Promise<(event: IngestedEvent) => string> {
  const { organizationId, environmentId } = job;
  const wanted = new Map(
    job.events.map(({ method, route }) => [nameOf({ method, route }), { method, route }]),
  );
  const ids = new Map<string, string>();
  const load = async (routes: string[]) => {
    const rows = await tx.endpoint.findMany({
      where: { environmentId, route: { in: routes } },
      select: { id: true, method: true, route: true },
    });
    for (const row of rows) ids.set(nameOf(row), row.id);
  };
  await load([...wanted.values()].map((endpoint) => endpoint.route));

  const missing = [...wanted].filter(([name]) => !ids.has(name)).map(([, endpoint]) => endpoint);
  if (missing.length > 0) {
    const free = Math.max(
      0,
      MAX_ENDPOINTS - (await tx.endpoint.count({ where: { environmentId } })),
    );
    // The same order in every worker, so two of them cannot wait for each other forever.
    const added = missing.toSorted((a, b) => (nameOf(a) < nameOf(b) ? -1 : 1)).slice(0, free);
    if (added.length < missing.length) added.push(OVERFLOW);
    await tx.endpoint.createMany({
      data: added.map((endpoint) => ({ ...endpoint, organizationId, environmentId })),
      skipDuplicates: true,
    });
    await load(added.map((endpoint) => endpoint.route));
  }

  // Once a minute is precise enough, and rows locked by another worker are about to be updated anyway.
  await tx.$executeRaw`
    UPDATE "Endpoint" SET "lastSeenAt" = ${seenAt} WHERE id IN (
      SELECT id FROM "Endpoint"
      WHERE id = ANY(${[...ids.values()]}::uuid[]) AND "organizationId" = ${organizationId}::uuid
        AND "lastSeenAt" < ${new Date(seenAt.getTime() - MINUTE_MS)}
      FOR UPDATE SKIP LOCKED)`;

  return (event) => {
    const id = ids.get(nameOf(event)) ?? ids.get(nameOf(OVERFLOW));
    if (!id) throw new Error('endpoint was not created');
    return id;
  };
}

/** Sums the events per endpoint and minute, in a fixed order for the same reason as above. */
function summarize(events: (IngestedEvent & { endpointId: string })[]): MinuteRow[] {
  const rows = new Map<string, MinuteRow>();
  for (const event of events) {
    const minute = Math.floor(Date.parse(event.occurredAt) / MINUTE_MS) * MINUTE_MS;
    const key = `${event.endpointId} ${minute}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        endpointId: event.endpointId,
        bucketStart: new Date(minute).toISOString(),
        requestCount: 0,
        count2xx: 0,
        count3xx: 0,
        count4xx: 0,
        count5xx: 0,
        abortedCount: 0,
        authFailureCount: 0,
        rateLimitedCount: 0,
        durationSumMs: 0,
        durationMaxMs: 0,
        latencyBuckets: emptyHistogram(),
      };
      rows.set(key, row);
    }
    row.requestCount += 1;
    // An aborted request got no answer, so its status code says nothing.
    if (event.errorCategory === 'ABORTED') row.abortedCount += 1;
    else if (event.status >= 500) row.count5xx += 1;
    else if (event.status >= 400) row.count4xx += 1;
    else if (event.status >= 300) row.count3xx += 1;
    else row.count2xx += 1;
    if (event.status === 401 || event.status === 403) row.authFailureCount += 1;
    if (event.status === 429) row.rateLimitedCount += 1;
    row.durationSumMs += event.durationMs;
    row.durationMaxMs = Math.max(row.durationMaxMs, event.durationMs);
    const bucket = bucketIndex(event.durationMs);
    row.latencyBuckets[bucket] = (row.latencyBuckets[bucket] ?? 0) + 1;
  }
  return [...rows.keys()].sort().flatMap((key) => rows.get(key) ?? []);
}

async function addToMetrics(tx: TenantTransaction, job: IngestJob, rows: MinuteRow[]) {
  await tx.$executeRaw`
    INSERT INTO "EndpointMetric" ("organizationId", "environmentId", "endpointId", granularity,
      "bucketStart", "requestCount", "count2xx", "count3xx", "count4xx", "count5xx",
      "abortedCount", "authFailureCount", "rateLimitedCount", "durationSumMs", "durationMaxMs",
      "latencyBuckets")
    SELECT ${job.organizationId}::uuid, ${job.environmentId}::uuid, r."endpointId", 'MINUTE',
      r."bucketStart", r."requestCount", r."count2xx", r."count3xx", r."count4xx", r."count5xx",
      r."abortedCount", r."authFailureCount", r."rateLimitedCount", r."durationSumMs",
      r."durationMaxMs", r."latencyBuckets"
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r("endpointId" uuid,
      "bucketStart" timestamptz, "requestCount" int, "count2xx" int, "count3xx" int,
      "count4xx" int, "count5xx" int, "abortedCount" int, "authFailureCount" int,
      "rateLimitedCount" int, "durationSumMs" float8, "durationMaxMs" real, "latencyBuckets" int[])
    ON CONFLICT ("endpointId", granularity, "bucketStart") DO UPDATE SET
      "requestCount" = "EndpointMetric"."requestCount" + excluded."requestCount",
      "count2xx" = "EndpointMetric"."count2xx" + excluded."count2xx",
      "count3xx" = "EndpointMetric"."count3xx" + excluded."count3xx",
      "count4xx" = "EndpointMetric"."count4xx" + excluded."count4xx",
      "count5xx" = "EndpointMetric"."count5xx" + excluded."count5xx",
      "abortedCount" = "EndpointMetric"."abortedCount" + excluded."abortedCount",
      "authFailureCount" = "EndpointMetric"."authFailureCount" + excluded."authFailureCount",
      "rateLimitedCount" = "EndpointMetric"."rateLimitedCount" + excluded."rateLimitedCount",
      "durationSumMs" = "EndpointMetric"."durationSumMs" + excluded."durationSumMs",
      "durationMaxMs" = greatest("EndpointMetric"."durationMaxMs", excluded."durationMaxMs"),
      "latencyBuckets" = add_buckets("EndpointMetric"."latencyBuckets", excluded."latencyBuckets")`;
}

/**
 * Saves a batch completely or not at all. The batch ID is saved in the same transaction, so a
 * batch that arrives again is recognised and nothing is counted twice.
 */
export function storeBatch(db: PrismaClient, job: IngestJob): Promise<'stored' | 'duplicate'> {
  const { organizationId, environmentId, batchId } = job;
  const receivedAt = new Date(job.receivedAt);
  return withTenant(db, TenantScope.forJob(organizationId), async (tx) => {
    const { count } = await tx.ingestionBatch.createMany({
      data: [
        {
          organizationId,
          environmentId,
          batchId,
          eventCount: job.events.length,
          droppedBySdk: job.droppedCount,
        },
      ],
      skipDuplicates: true,
    });
    if (count === 0) return 'duplicate';

    if (job.events.length > 0) {
      const endpointOf = await resolveEndpoints(tx, job, receivedAt);
      const events = job.events.map((event) => ({ ...event, endpointId: endpointOf(event) }));
      await tx.monitoringEvent.createMany({
        data: events.map((event) => ({
          organizationId,
          environmentId,
          endpointId: event.endpointId,
          occurredAt: new Date(event.occurredAt),
          statusCode: event.status,
          durationMs: event.durationMs,
          errorCategory: event.errorCategory,
          correlationId: event.correlationId ?? null,
        })),
      });
      await addToMetrics(tx, job, summarize(events));
    }

    // Rows shared by every batch come last and change rarely, so batches seldom wait for each other.
    const halfMinuteAgo = new Date(receivedAt.getTime() - MINUTE_MS / 2);
    const stale = { OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: halfMinuteAgo } }] };
    await tx.environment.updateMany({
      where: { id: environmentId, ...stale },
      data: { lastSeenAt: receivedAt },
    });
    await tx.aPIKey.updateMany({
      where: {
        id: job.apiKeyId,
        OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: halfMinuteAgo } }],
      },
      data: { lastUsedAt: receivedAt },
    });
    await recordUsage(tx, organizationId, 'EVENTS_INGESTED', job.events.length, receivedAt);
    return 'stored';
  });
}
