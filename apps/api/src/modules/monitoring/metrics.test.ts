import { describe, expect, it } from 'vitest';
import { chooseResolution, combine, summarize } from './metrics.js';

const now = new Date('2026-12-20T12:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

describe('chooseResolution', () => {
  it.each([
    ['1 hour', ago(1), now, 'MINUTE', 60],
    ['24 hours', ago(24), now, 'MINUTE', 300],
    ['7 days', ago(168), now, 'HOUR', 3600],
    ['30 days', ago(720), now, 'DAY', 86_400],
    ['1 hour, but 5 days ago, when minute rows are gone', ago(121), ago(120), 'HOUR', 3600],
  ])('%s', (_name, from, to, granularity, seconds) => {
    expect(chooseResolution(from, to, now)).toEqual({ granularity, seconds });
  });
});

describe('summarize', () => {
  it('counts client errors apart from failures', () => {
    const row = { ...combine([]), requests: 10, count2xx: 5, count4xx: 3, count5xx: 1, aborted: 1 };
    expect(summarize(row)).toMatchObject({
      successful: 5,
      clientErrors: 3,
      failed: 2,
      errorRate: 0.2,
    });
  });

  it('says "unknown" and not "zero" without requests', () => {
    expect(summarize(combine([]))).toMatchObject({ requests: 0, errorRate: null, p95Ms: null });
  });
});
