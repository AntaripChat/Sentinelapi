import { describe, expect, it } from 'vitest';
import {
  addHistograms,
  BUCKET_COUNT,
  bucketIndex,
  emptyHistogram,
  percentile,
} from './histogram.js';

// A fixed sequence, so a failure can be repeated.
let seed = 7;
const random = () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return (seed + 1) / 2_147_483_650;
};
const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());

function build(values: number[]): number[] {
  const histogram = emptyHistogram();
  for (const value of values) {
    const i = bucketIndex(value);
    histogram[i] = (histogram[i] ?? 0) + 1;
  }
  return histogram;
}

describe('histogram', () => {
  it('covers everything from 0 to beyond 30 seconds', () => {
    expect([0, 1, 1.1, 1e9].map(bucketIndex)).toEqual([0, 0, 1, BUCKET_COUNT - 1]);
  });

  it('keeps P95 and P99 within 10% of the exact value', () => {
    for (let run = 0; run < 200; run += 1) {
      const centre = 1.5 + random() * 5;
      const spread = 0.2 + random() * 0.9;
      const values = Array.from({ length: 5000 }, () => Math.exp(centre + spread * normal()));
      const sorted = values.toSorted((a, b) => a - b);
      for (const fraction of [0.95, 0.99]) {
        const exact = sorted[Math.ceil(fraction * sorted.length) - 1] ?? 0;
        const estimate = percentile(build(values), fraction, sorted.at(-1) ?? 0) ?? 0;
        expect(Math.abs(estimate - exact) / exact).toBeLessThan(0.1);
      }
    }
  });

  it('gives the same result merged as it does measured together', () => {
    const [a, b] = [
      [5, 10, 20, 900],
      [1, 40, 60_000],
    ];
    expect(addHistograms(build(a), build(b))).toEqual(build([...a, ...b]));
  });

  it('never exceeds the real maximum and has no answer without data', () => {
    expect(percentile(build([100, 100, 100]), 0.99, 100)).toBeLessThanOrEqual(100);
    expect(percentile(build([70_000]), 0.95, 70_000)).toBeLessThanOrEqual(70_000);
    expect(percentile(emptyHistogram(), 0.95, 0)).toBeNull();
  });
});
