'use client';

import {
  alertPageSchema,
  alertRuleListSchema,
  channelListSchema,
  type Alert,
  type RuleType,
} from '@sentinelapi/shared';
import { api } from './api';
import { REFRESH_MS } from './hooks';

export const alertsQuery = (org: string, projectId: string, statuses: Alert['status'][]) => ({
  queryKey: ['alerts', projectId, statuses],
  queryFn: () => {
    const query = new URLSearchParams({ projectId, limit: '50' });
    for (const status of statuses) query.append('status', status);
    return api('GET', `/alerts?${query}`, { org, schema: alertPageSchema });
  },
  refetchInterval: REFRESH_MS,
});

export const alertRulesQuery = (org: string, projectId: string) => ({
  queryKey: ['alert-rules', projectId],
  queryFn: () =>
    api('GET', `/alert-rules?projectId=${projectId}`, { org, schema: alertRuleListSchema }),
});

export const channelsQuery = (org: string) => ({
  queryKey: ['channels', org],
  queryFn: () => api('GET', '/notification-channels', { org, schema: channelListSchema }),
});

/** How each rule type is explained, and the unit people type its threshold in. */
export const RULE_TEXT: Record<
  RuleType,
  { label: string; threshold: string; unit: string; factor: number }
> = {
  DOWNTIME: {
    label: 'API is down',
    threshold: 'Failed checks in a row',
    unit: 'checks',
    factor: 1,
  },
  ERROR_RATE: {
    label: 'High error rate',
    threshold: 'Failed requests over (%)',
    unit: '%',
    factor: 100,
  },
  LATENCY_P95: { label: 'Slow responses', threshold: 'P95 over (ms)', unit: 'ms', factor: 1 },
  CRITICAL_FINDING: {
    label: 'Critical security finding',
    threshold: 'Open critical findings',
    unit: 'findings',
    factor: 1,
  },
  VOLUME_CHANGE: {
    label: 'Traffic dropped',
    threshold: 'Below this share of normal (%)',
    unit: '%',
    factor: 100,
  },
};
