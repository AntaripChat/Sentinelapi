'use client';

import {
  apiSpecListSchema,
  findingDetailSchema,
  findingListSchema,
  scanListSchema,
  securityScoreSchema,
  type FindingStatus,
} from '@sentinelapi/shared';
import { api } from './api';

/** Faster while a scan runs, so its result appears soon after it is done. */
const whileScanning = (running: boolean) => (running ? 2_000 : 30_000);

export const scoreQuery = (org: string, projectId: string, environmentId: string) => ({
  queryKey: ['security-score', environmentId],
  queryFn: () =>
    api('GET', `/projects/${projectId}/security-score?environmentId=${environmentId}`, {
      org,
      schema: securityScoreSchema,
    }),
});

export const scansQuery = (org: string, projectId: string, environmentId: string) => ({
  queryKey: ['scans', environmentId],
  queryFn: () =>
    api('GET', `/projects/${projectId}/security-scans?environmentId=${environmentId}`, {
      org,
      schema: scanListSchema,
    }),
  refetchInterval: (query: { state: { data?: { data: { status: string }[] } } }) =>
    whileScanning(
      query.state.data?.data.some(
        (scan) => scan.status === 'QUEUED' || scan.status === 'RUNNING',
      ) ?? false,
    ),
});

export const findingsQuery = (
  org: string,
  projectId: string,
  environmentId: string,
  statuses: FindingStatus[],
) => ({
  queryKey: ['findings', environmentId, statuses],
  queryFn: () => {
    const query = new URLSearchParams({ environmentId });
    for (const status of statuses) query.append('status', status);
    return api('GET', `/projects/${projectId}/findings?${query}`, {
      org,
      schema: findingListSchema,
    });
  },
});

export const findingQuery = (org: string, id: string) => ({
  queryKey: ['finding', id],
  queryFn: () => api('GET', `/security/findings/${id}`, { org, schema: findingDetailSchema }),
});

export const specsQuery = (org: string, environmentId: string) => ({
  queryKey: ['specs', environmentId],
  queryFn: () =>
    api('GET', `/environments/${environmentId}/api-specs`, { org, schema: apiSpecListSchema }),
});

export const FINDING_STATUS_LABEL: Record<FindingStatus, string> = {
  OPEN: 'Open',
  ACKNOWLEDGED: 'Acknowledged',
  FIXED: 'Fixed',
  ACCEPTED_RISK: 'Accepted risk',
  FALSE_POSITIVE: 'False positive',
};

export const SOURCE_LABEL = {
  SDK_POSTURE: 'Seen by the plugin inside your app',
  TELEMETRY: 'Seen in your traffic',
  OPENAPI_SPEC: 'Found in your OpenAPI document',
  SAFE_HTTP_CHECK: 'Seen in an answer of your host',
} as const;
