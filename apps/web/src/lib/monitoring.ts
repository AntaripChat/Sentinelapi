'use client';

import {
  endpointListSchema,
  eventPageSchema,
  metricsSchema,
  projectHealthSchema,
  uptimeSchema,
  type Metrics,
} from '@sentinelapi/shared';
import { keepPreviousData } from '@tanstack/react-query';
import { api } from './api';
import { periodRange, REFRESH_MS, type Period } from './hooks';

// The previous numbers stay on screen while new ones load, so nothing jumps.
const live = { refetchInterval: REFRESH_MS, placeholderData: keepPreviousData };

export const healthQuery = (org: string, projectId: string) => ({
  queryKey: ['health', projectId],
  queryFn: () => api('GET', `/projects/${projectId}/health`, { org, schema: projectHealthSchema }),
  refetchInterval: REFRESH_MS,
});

interface MetricsFilter {
  org: string;
  projectId: string;
  environmentId: string;
  endpointId?: string;
  period: Period;
}

export const metricsQuery = ({
  org,
  projectId,
  environmentId,
  endpointId,
  period,
}: MetricsFilter) => ({
  queryKey: ['metrics', projectId, environmentId, endpointId, period],
  queryFn: async () => {
    const range = periodRange(period);
    const query = new URLSearchParams({
      ...range,
      environmentId,
      ...(endpointId && { endpointId }),
    });
    const metrics = await api('GET', `/projects/${projectId}/metrics?${query}`, {
      org,
      schema: metricsSchema,
    });
    return { ...metrics, ...range };
  },
  ...live,
});

export const endpointsQuery = ({ org, projectId, environmentId, period }: MetricsFilter) => ({
  queryKey: ['endpoints', projectId, environmentId, period],
  queryFn: () => {
    const query = new URLSearchParams({ ...periodRange(period), environmentId });
    return api('GET', `/projects/${projectId}/endpoints?${query}`, {
      org,
      schema: endpointListSchema,
    });
  },
  ...live,
});

export const uptimeQuery = (org: string, environmentId: string, period: Period) => ({
  queryKey: ['uptime', environmentId, period],
  queryFn: () =>
    api(
      'GET',
      `/environments/${environmentId}/uptime?${new URLSearchParams(periodRange(period))}`,
      {
        org,
        schema: uptimeSchema,
      },
    ),
  ...live,
});

export const eventsQuery = (
  org: string,
  projectId: string,
  filter: { environmentId: string; endpointId: string; failedOnly: boolean },
) => ({
  queryKey: ['events', projectId, filter],
  queryFn: () => {
    const query = new URLSearchParams({
      environmentId: filter.environmentId,
      endpointId: filter.endpointId,
      failedOnly: String(filter.failedOnly),
      limit: '25',
    });
    return api('GET', `/projects/${projectId}/events?${query}`, { org, schema: eventPageSchema });
  },
  ...live,
});

export type Point = { at: number } & Partial<Omit<Metrics['series'][number], 'at'>>;

/**
 * Puts back the periods without data as empty points. Without them a chart would draw a straight
 * line across a gap, as if something had been measured there.
 */
export function withGaps(
  metrics: Pick<Metrics, 'series' | 'resolutionSeconds'> & { from: string; to: string },
): Point[] {
  const step = metrics.resolutionSeconds * 1000;
  const known = new Map(metrics.series.map((point) => [Date.parse(point.at), point]));
  const points: Point[] = [];
  const end = Date.parse(metrics.to);
  for (let at = Math.floor(Date.parse(metrics.from) / step) * step; at < end; at += step) {
    points.push({ ...known.get(at), at });
  }
  return points;
}

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

export const formatCount = (value: number) =>
  value < 10_000 ? number.format(value) : compact.format(value);
export const formatPercent = (share: number | null | undefined, digits = 2) =>
  share === null || share === undefined ? '–' : `${Number((share * 100).toFixed(digits))}%`;
/** Keeps a number and its unit on one line. */
const NBSP = '\u00A0';

export const formatMs = (ms: number | null | undefined) =>
  ms === null || ms === undefined
    ? '–'
    : ms >= 10_000
      ? `${Number((ms / 1000).toFixed(1))}${NBSP}s`
      : `${ms < 10 ? Number(ms.toFixed(1)) : number.format(ms)}${NBSP}ms`;
