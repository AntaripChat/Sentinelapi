'use client';

import type { Alert, MetricsSummary, Project, Uptime } from '@sentinelapi/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { alertRulesQuery } from '@/lib/alerts';
import { PERIODS, useFilters, type Period } from '@/lib/hooks';
import { formatCount, formatMs, formatPercent } from '@/lib/monitoring';
import { ALERT_STATUS_LABEL, SeverityBadge } from './badges';
import type { Limits } from './charts';
import { useCurrentOrganization } from './organization-context';
import { EmptyState, ENVIRONMENT_LABEL, formatDate } from './ui';

const SELECT = 'rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm';

/**
 * `onlyPeriod` is for pages whose content already belongs to one environment, `onlyEnvironment`
 * for pages that do not depend on a period.
 */
export function FilterBar({
  project,
  onlyPeriod = false,
  onlyEnvironment = false,
}: {
  project: Project;
  onlyPeriod?: boolean;
  onlyEnvironment?: boolean;
}) {
  const { environment, period, set } = useFilters(project);
  return (
    <div className="flex flex-wrap gap-3">
      {!onlyEnvironment && (
        <select
          aria-label="Period"
          className={SELECT}
          value={period}
          onChange={(event) => set({ range: event.target.value as Period })}
        >
          {Object.entries(PERIODS).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      )}
      {!onlyPeriod && (
        <select
          aria-label="Environment"
          className={SELECT}
          value={environment.type}
          onChange={(event) => set({ env: event.target.value as typeof environment.type })}
        >
          {project.environments.map(({ type }) => (
            <option key={type} value={type}>
              {ENVIRONMENT_LABEL[type]}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function StatTile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-4 py-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold">{value}</dd>
      {note && <dd className="mt-0.5 text-sm text-muted">{note}</dd>}
    </div>
  );
}

export function SummaryTiles({
  totals,
  uptime,
}: {
  totals: MetricsSummary;
  uptime?: Uptime | undefined;
}) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <StatTile
        label="Requests"
        value={formatCount(totals.requests)}
        note={`${formatCount(totals.clientErrors)} client errors (4xx)`}
      />
      <StatTile
        label="Error rate"
        value={formatPercent(totals.errorRate)}
        note={`${formatCount(totals.failed)} failed`}
      />
      <StatTile
        label="P95 response time"
        value={formatMs(totals.p95Ms)}
        note={`Average ${formatMs(totals.avgMs)}, P99 ${formatMs(totals.p99Ms)}`}
      />
      {uptime && (
        <StatTile
          label="Uptime"
          value={formatPercent(uptime.uptime)}
          note={uptime.checks ? `Checks: ${formatCount(uptime.checks)}` : 'Not set up'}
        />
      )}
    </dl>
  );
}

/** Limits of the active rules, drawn into the charts. */
export function useLimits(project: Project, environmentId: string): Limits {
  const { organization } = useCurrentOrganization();
  const rules = useQuery(alertRulesQuery(organization.id, project.id)).data?.data ?? [];
  const limit = (type: string) =>
    rules.find(
      (rule) =>
        rule.enabled &&
        rule.type === type &&
        (rule.environmentId === null || rule.environmentId === environmentId),
    )?.threshold;
  return { errorRate: limit('ERROR_RATE'), p95Ms: limit('LATENCY_P95') };
}

/** Shown while an environment has never reported anything. */
export function SetupHint({ project, children }: { project: Project; children?: ReactNode }) {
  const { organization } = useCurrentOrganization();
  const { environment } = useFilters(project);
  return (
    <EmptyState title={`No data from ${ENVIRONMENT_LABEL[environment.type].toLowerCase()} yet`}>
      <p>
        Create an{' '}
        <Link
          className="text-accent underline"
          href={`/o/${organization.slug}/p/${project.slug}/api-keys`}
        >
          API key
        </Link>{' '}
        and add the plugin to your Fastify app. The first requests appear within a minute.
      </p>
      <pre className="mt-4 overflow-x-auto rounded-md border border-line bg-surface p-3 text-left text-xs">
        {`app.register(SentinelAPI({
  apiKey: process.env.SENTINEL_API_KEY,
  endpoint: '${typeof window === 'undefined' ? '' : window.location.origin}',
  environment: '${environment.type.toLowerCase()}',
}));`}
      </pre>
      {children}
    </EmptyState>
  );
}

export function AlertList({ alerts, base }: { alerts: Alert[]; base: string }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {alerts.map((alert) => (
        <li key={alert.id}>
          <Link href={`${base}/${alert.id}`} className="block px-2 py-3 hover:bg-surface">
            <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="font-medium">{alert.title}</span>
              <span className="flex gap-4 text-sm">
                <SeverityBadge severity={alert.severity} />
                <span className="text-muted">{ALERT_STATUS_LABEL[alert.status]}</span>
              </span>
            </span>
            <span className="mt-1 block text-sm text-muted">{alert.reason}</span>
            <span className="mt-1 block text-sm text-muted">{formatDate(alert.triggeredAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const REASON: Record<string, string> = {
  status: 'error status',
  timeout: 'no answer in time',
  dns: 'host name not found',
  tls: 'certificate problem',
  connection: 'connection failed',
  blocked_address: 'private address',
};

/** The last checks, oldest on the left. Failed ones differ in height as well as in colour. */
export function UptimeStrip({ uptime }: { uptime: Uptime }) {
  const checks = uptime.recent.toReversed();
  const latest = uptime.recent[0];
  if (!latest) return null;
  const failed = checks.filter((check) => !check.isUp).length;
  return (
    <section aria-label="Uptime checks" className="rounded-lg border border-line bg-surface p-4">
      <h2 className="font-medium">Uptime checks</h2>
      <p className="text-sm text-muted">
        Last check: {latest.isUp ? 'up' : 'down'}
        {latest.statusCode !== null && `, status ${latest.statusCode}`}
        {latest.failureReason && ` (${REASON[latest.failureReason] ?? latest.failureReason})`},{' '}
        {formatDate(latest.checkedAt)}
      </p>
      <svg
        role="img"
        aria-label={`${failed} of the last ${checks.length} checks failed`}
        viewBox={`0 0 ${Math.max(30, checks.length) * 10} 32`}
        preserveAspectRatio="none"
        className="mt-3 h-8 w-full"
      >
        {checks.map((check, i) => (
          <rect
            key={check.checkedAt}
            x={i * 10 + 1}
            y={check.isUp ? 12 : 0}
            width="8"
            height={check.isUp ? 20 : 32}
            className={check.isUp ? 'fill-good' : 'fill-critical'}
          >
            <title>
              {`${formatDate(check.checkedAt)}: ${check.isUp ? `up, ${formatMs(check.latencyMs)}` : 'down'}`}
            </title>
          </rect>
        ))}
      </svg>
    </section>
  );
}
