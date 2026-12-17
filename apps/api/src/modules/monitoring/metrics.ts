import { Prisma, sumHistograms, type TenantTransaction } from '@sentinelapi/database';
import type { MetricsSummary } from '@sentinelapi/shared';
import { addHistograms, emptyHistogram, percentile } from '../../platform/histogram.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Minute rows are deleted after 3 days, so a chart may use them only up to a little before that. */
const MINUTE_ROWS_SECONDS = 3 * DAY - HOUR;

const STORED_SECONDS = { MINUTE, HOUR };

export interface Resolution {
  granularity: 'MINUTE' | 'HOUR' | 'DAY';
  seconds: number;
}

/** Picks the size of a chart point, so that a chart never gets more than a few hundred points. */
export function chooseResolution(from: Date, to: Date, now: Date): Resolution {
  const length = (to.getTime() - from.getTime()) / 1000;
  const age = (now.getTime() - from.getTime()) / 1000;
  if (length <= DAY && age <= MINUTE_ROWS_SECONDS) {
    return { granularity: 'MINUTE', seconds: length <= 3 * HOUR ? MINUTE : 5 * MINUTE };
  }
  return length <= 14 * DAY
    ? { granularity: 'HOUR', seconds: HOUR }
    : { granularity: 'DAY', seconds: DAY };
}

export interface MetricRow {
  requests: number;
  count2xx: number;
  count3xx: number;
  count4xx: number;
  count5xx: number;
  aborted: number;
  durationSumMs: number;
  durationMaxMs: number;
  buckets: number[];
}

const SUMS = Prisma.sql`
  sum("requestCount")::int AS requests, sum("count2xx")::int AS "count2xx",
  sum("count3xx")::int AS "count3xx", sum("count4xx")::int AS "count4xx",
  sum("count5xx")::int AS "count5xx", sum("abortedCount")::int AS aborted,
  sum("durationSumMs") AS "durationSumMs", max("durationMaxMs")::float8 AS "durationMaxMs",
  ${sumHistograms} AS buckets`;

export interface MetricFilter {
  organizationId: string;
  environmentId: string;
  endpointId?: string | undefined;
  from: Date;
  to: Date;
  resolution: Resolution;
}

// Raw SQL is not covered by the automatic tenant filter, so the organization is named here.
const conditions = (filter: MetricFilter) => Prisma.sql`
  "organizationId" = ${filter.organizationId}::uuid
  AND "environmentId" = ${filter.environmentId}::uuid
  AND granularity = ${filter.resolution.granularity}::"MetricGranularity"
  AND "bucketStart" >= ${floorTo(filter.from, filter.resolution.seconds)}
  AND "bucketStart" < ${filter.to}
  ${filter.endpointId ? Prisma.sql`AND "endpointId" = ${filter.endpointId}::uuid` : Prisma.empty}`;

/** The start of the period that contains `date`, counted in UTC. */
export function floorTo(date: Date, seconds: number): Date {
  const size = seconds * 1000;
  return new Date(Math.floor(date.getTime() / size) * size);
}

/**
 * One row for the whole period. `seconds` only rounds the start, so it must be the size of the
 * stored rows and never the length of the period.
 */
export async function queryTotals(
  tx: TenantTransaction,
  filter: Omit<MetricFilter, 'resolution'> & { granularity: 'MINUTE' | 'HOUR' },
): Promise<MetricRow> {
  const resolution = {
    granularity: filter.granularity,
    seconds: STORED_SECONDS[filter.granularity],
  };
  const [row] = await tx.$queryRaw<(MetricRow | { requests: null })[]>`
    SELECT ${SUMS} FROM "EndpointMetric" WHERE ${conditions({ ...filter, resolution })}`;
  return !row || row.requests === null ? combine([]) : row;
}

export const queryByTime = (tx: TenantTransaction, filter: MetricFilter) =>
  tx.$queryRaw<(MetricRow & { at: Date })[]>`
    SELECT date_bin(make_interval(secs => ${filter.resolution.seconds}::int), "bucketStart",
      '2000-01-01T00:00:00Z'::timestamptz) AS at, ${SUMS}
    FROM "EndpointMetric" WHERE ${conditions(filter)} GROUP BY at ORDER BY at`;

export const queryByEndpoint = (tx: TenantTransaction, filter: MetricFilter) =>
  tx.$queryRaw<(MetricRow & { endpointId: string })[]>`
    SELECT "endpointId", ${SUMS}
    FROM "EndpointMetric" WHERE ${conditions(filter)} GROUP BY "endpointId"`;

/** Adds rows together. Percentiles stay correct because histograms, not percentiles, are added. */
export function combine(rows: MetricRow[]): MetricRow {
  const total: MetricRow = {
    requests: 0,
    count2xx: 0,
    count3xx: 0,
    count4xx: 0,
    count5xx: 0,
    aborted: 0,
    durationSumMs: 0,
    durationMaxMs: 0,
    buckets: emptyHistogram(),
  };
  for (const row of rows) {
    total.requests += row.requests;
    total.count2xx += row.count2xx;
    total.count3xx += row.count3xx;
    total.count4xx += row.count4xx;
    total.count5xx += row.count5xx;
    total.aborted += row.aborted;
    total.durationSumMs += row.durationSumMs;
    total.durationMaxMs = Math.max(total.durationMaxMs, row.durationMaxMs);
    total.buckets = addHistograms(total.buckets, row.buckets);
  }
  return total;
}

const round = (value: number | null, digits: number) =>
  value === null ? null : Number(value.toFixed(digits));

/** The definitions of section 1.6 of the product requirements, in one place. */
export function summarize(row: MetricRow): MetricsSummary {
  const failed = row.count5xx + row.aborted;
  const { requests, buckets, durationMaxMs } = row;
  return {
    requests,
    successful: row.count2xx + row.count3xx,
    clientErrors: row.count4xx,
    failed,
    errorRate: requests === 0 ? null : round(failed / requests, 5),
    avgMs: requests === 0 ? null : round(row.durationSumMs / requests, 2),
    p95Ms: round(percentile(buckets, 0.95, durationMaxMs), 2),
    p99Ms: round(percentile(buckets, 0.99, durationMaxMs), 2),
  };
}
