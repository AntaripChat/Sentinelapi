import { describe, expect, it } from 'vitest';
import { formatCount, formatMs, formatPercent, withGaps } from './monitoring';

describe('withGaps', () => {
  it('shows a period without data as empty, not as zero', () => {
    const base = {
      successful: 1,
      clientErrors: 0,
      failed: 0,
      errorRate: 0,
      avgMs: 1,
      p95Ms: 1,
      p99Ms: 1,
      status: { '2xx': 1, '3xx': 0, '4xx': 0, '5xx': 0, aborted: 0 },
    };
    const points = withGaps({
      from: '2026-12-20T10:00:30Z',
      to: '2026-12-20T10:04:00Z',
      resolutionSeconds: 60,
      series: [
        { ...base, at: '2026-12-20T10:00:00.000Z', requests: 5 },
        { ...base, at: '2026-12-20T10:03:00.000Z', requests: 7 },
      ],
    });
    expect(points.map((point) => point.requests)).toEqual([5, undefined, undefined, 7]);
  });
});

describe('formatting', () => {
  it('keeps "unknown" apart from zero', () => {
    expect([formatPercent(null), formatPercent(0), formatPercent(0.0512)]).toEqual([
      '–',
      '0%',
      '5.12%',
    ]);
    expect([formatMs(null), formatMs(0.4), formatMs(1234), formatMs(12_340)]).toEqual([
      '–',
      '0.4\u00A0ms',
      '1,234\u00A0ms',
      '12.3\u00A0s',
    ]);
    expect([formatCount(9999), formatCount(12_900)]).toEqual(['9,999', '12.9K']);
  });
});
