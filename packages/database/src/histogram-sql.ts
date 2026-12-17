import { Prisma } from './generated/client.js';

/** Length of "latencyBuckets". The ranges are defined in apps/api/src/platform/histogram.ts. */
export const LATENCY_BUCKETS = 48;

/**
 * Adds up histograms with one built-in sum per range. It looks clumsy, but on a day of minute rows
 * it took 50 ms where a custom aggregate function took more than a second.
 */
export const sumHistograms: Prisma.Sql = Prisma.raw(
  `ARRAY[${Array.from(
    { length: LATENCY_BUCKETS },
    (_, i) => `coalesce(sum("latencyBuckets"[${i + 1}]), 0)`,
  ).join(', ')}]::int[]`,
);
