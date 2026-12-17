import { LATENCY_BUCKETS } from '@sentinelapi/database';

/**
 * Latency histogram with 48 ranges, each 25% wider than the one before: 0-1 ms, 1-1.25 ms, ...
 * The last range has no upper end. Histograms can be added together, percentiles cannot.
 */
export const BUCKET_COUNT = LATENCY_BUCKETS;
const GROWTH = 1.25;
const UPPER_BOUNDS = Array.from({ length: BUCKET_COUNT - 1 }, (_, i) => GROWTH ** i);

export const emptyHistogram = (): number[] => Array<number>(BUCKET_COUNT).fill(0);

export function bucketIndex(durationMs: number): number {
  const index = UPPER_BOUNDS.findIndex((bound) => durationMs <= bound);
  return index === -1 ? BUCKET_COUNT - 1 : index;
}

export function addHistograms(a: readonly number[], b: readonly number[]): number[] {
  return Array.from({ length: BUCKET_COUNT }, (_, i) => (a[i] ?? 0) + (b[i] ?? 0));
}

/** Estimates a percentile. The real maximum closes the last range and caps every estimate. */
export function percentile(
  histogram: readonly number[],
  fraction: number,
  maxMs: number,
): number | null {
  const total = histogram.reduce((sum, count) => sum + count, 0);
  if (total === 0) return null;
  const rank = fraction * total;
  let seen = 0;
  for (const [i, count] of histogram.entries()) {
    if (count > 0 && seen + count >= rank) {
      const lower = i === 0 ? 0 : (UPPER_BOUNDS[i - 1] ?? 0);
      const upper = Math.min(UPPER_BOUNDS[i] ?? maxMs, maxMs);
      return Math.min(maxMs, lower + ((upper - lower) * (rank - seen)) / count);
    }
    seen += count;
  }
  return maxMs;
}
