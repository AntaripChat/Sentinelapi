'use client';

import {
  notificationPageSchema,
  organizationListSchema,
  projectPageSchema,
  type Environment,
  type Organization,
  type Project,
} from '@sentinelapi/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { api, session } from './api';

export function useSession() {
  return useSyncExternalStore(session.subscribe, session.get, () => 'unknown' as const);
}

const noUpdates = () => () => undefined;

/** Reads "#token=..." from an email link. The server never sees this part of an address. */
export function useLinkToken(): string {
  return useSyncExternalStore(
    noUpdates,
    () => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '',
    () => '',
  );
}

export const organizationsQuery = {
  queryKey: ['organizations'],
  queryFn: () => api('GET', '/organizations', { schema: organizationListSchema }),
};

export const projectsQuery = (org: string) => ({
  queryKey: ['projects', org],
  queryFn: () => api('GET', '/projects?limit=100', { org, schema: projectPageSchema }),
});

/** The organization named in the address, or undefined if the user is not a member. */
export function useOrganization(): Organization | undefined {
  const { org } = useParams<{ org: string }>();
  return useQuery(organizationsQuery).data?.data.find((o) => o.slug === org);
}

export function useProject(organization: Organization): Project | undefined {
  const { project } = useParams<{ project: string }>();
  return useQuery(projectsQuery(organization.id)).data?.data.find((p) => p.slug === project);
}

/** Often enough for a dashboard, and paused by the browser while the tab is hidden. */
export const REFRESH_MS = 30_000;

export const notificationsQuery = (org: string) => ({
  queryKey: ['notifications', org],
  queryFn: () => api('GET', '/notifications?limit=50', { org, schema: notificationPageSchema }),
  refetchInterval: REFRESH_MS,
});

const HOUR_MS = 3_600_000;
export const PERIODS = {
  '1h': { label: 'Last hour', ms: HOUR_MS },
  '24h': { label: 'Last 24 hours', ms: 24 * HOUR_MS },
  '7d': { label: 'Last 7 days', ms: 7 * 24 * HOUR_MS },
  '30d': { label: 'Last 30 days', ms: 30 * 24 * HOUR_MS },
  '90d': { label: 'Last 90 days', ms: 90 * 24 * HOUR_MS },
} as const;
export type Period = keyof typeof PERIODS;

const isPeriod = (value: string | null): value is Period => value !== null && value in PERIODS;

/** The period as the API wants it, ending now. Call it when asking, not while rendering. */
export function periodRange(period: Period): { from: string; to: string } {
  const to = Date.now();
  return {
    from: new Date(to - PERIODS[period].ms).toISOString(),
    to: new Date(to).toISOString(),
  };
}

/** Environment and period live in the address, so a view can be shared and survives a reload. */
export function useFilters(project: Project) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const wanted = params.get('env')?.toUpperCase();
  // Without a choice: the environment that reported last, and production if there is none.
  const byLastSeen = project.environments.toSorted((a, b) =>
    (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''),
  );
  const fallback = byLastSeen[0]?.lastSeenAt
    ? byLastSeen[0]
    : project.environments.find((e) => e.type === 'PRODUCTION');
  const environment = (project.environments.find((e) => e.type === wanted) ??
    fallback) as Environment;
  const range = params.get('range');
  const period = isPeriod(range) ? range : '24h';

  const set = (changes: { env?: Environment['type']; range?: Period }) => {
    const next = new URLSearchParams(params);
    if (changes.env) next.set('env', changes.env.toLowerCase());
    if (changes.range) next.set('range', changes.range);
    router.replace(`${pathname}?${next}`, { scroll: false });
  };
  return { environment, period, set };
}
