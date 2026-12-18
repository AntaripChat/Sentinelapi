'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { HealthBadge } from '@/components/badges';
import { RequestsChart } from '@/components/charts';
import { AlertList, FilterBar, SetupHint, SummaryTiles } from '@/components/monitoring-parts';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import { ENVIRONMENT_LABEL, ErrorNotice, Loading, PageHeader } from '@/components/ui';
import { alertsQuery } from '@/lib/alerts';
import { useFilters } from '@/lib/hooks';
import { scoreQuery } from '@/lib/security';
import {
  formatCount,
  formatMs,
  formatPercent,
  healthQuery,
  metricsQuery,
  uptimeQuery,
} from '@/lib/monitoring';

export default function ProjectOverviewPage() {
  const { organization } = useCurrentOrganization();
  const project = useCurrentProject();
  const { environment, period } = useFilters(project);
  const org = organization.id;
  const base = `/o/${organization.slug}/p/${project.slug}`;
  const filter = { org, projectId: project.id, environmentId: environment.id, period };
  const health = useQuery(healthQuery(org, project.id));
  const metrics = useQuery(metricsQuery(filter));
  const uptime = useQuery(uptimeQuery(org, environment.id, period));
  const alerts = useQuery(alertsQuery(org, project.id, ['OPEN', 'ACKNOWLEDGED']));
  const score = useQuery(scoreQuery(org, project.id, environment.id));
  const current = health.data?.data.find((e) => e.environmentId === environment.id);

  return (
    <>
      <PageHeader title={project.name}>
        <FilterBar project={project} />
      </PageHeader>
      <ErrorNotice error={metrics.error ?? health.error} />
      {(metrics.isPending || health.isPending) && <Loading />}
      {current?.state === 'NO_DATA' ? (
        <SetupHint project={project} />
      ) : (
        metrics.data && (
          <div className="space-y-6">
            <SummaryTiles totals={metrics.data.totals} uptime={uptime.data} />
            {score.data && (
              <Link
                href={`${base}/security?env=${environment.type.toLowerCase()}`}
                className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-line bg-surface px-4 py-3 hover:border-muted"
              >
                <span className="text-sm text-muted">Security score</span>
                <span>
                  <span className="text-2xl font-semibold">{score.data.score ?? '–'}</span>
                  <span className="text-sm text-muted">
                    {score.data.score === null
                      ? ' not assessed yet'
                      : ` / 100 · ${score.data.checksRun} of ${score.data.checksTotal} checks ran`}
                  </span>
                </span>
              </Link>
            )}
            <RequestsChart data={metrics.data} />
          </div>
        )
      )}

      {alerts.data && alerts.data.data.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-3 font-medium">Open alerts</h2>
          <AlertList alerts={alerts.data.data} base={`${base}/alerts`} />
        </section>
      )}

      {health.data && (
        <section className="mt-10">
          <h2 className="mb-3 font-medium">Environments, last 24 hours</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-xl text-left text-sm tabular-nums">
              <thead className="text-muted">
                <tr>
                  <th className="py-2 pr-4 font-normal">Environment</th>
                  <th className="py-2 pr-4 font-normal">Status</th>
                  <th className="py-2 pr-4 text-right font-normal">Requests</th>
                  <th className="py-2 pr-4 text-right font-normal">Error rate</th>
                  <th className="py-2 pr-4 text-right font-normal">P95</th>
                  <th className="py-2 text-right font-normal">Uptime</th>
                </tr>
              </thead>
              <tbody>
                {health.data.data.map((row) => (
                  <tr key={row.environmentId} className="border-t border-line">
                    <th className="py-2.5 pr-4 font-medium">
                      <Link
                        className="underline decoration-line underline-offset-4"
                        href={`${base}?env=${row.type.toLowerCase()}&range=${period}`}
                      >
                        {ENVIRONMENT_LABEL[row.type]}
                      </Link>
                    </th>
                    <td className="py-2.5 pr-4">
                      <HealthBadge state={row.state} />
                    </td>
                    <td className="py-2.5 pr-4 text-right">{formatCount(row.summary.requests)}</td>
                    <td className="py-2.5 pr-4 text-right">
                      {formatPercent(row.summary.errorRate)}
                    </td>
                    <td className="py-2.5 pr-4 text-right">{formatMs(row.summary.p95Ms)}</td>
                    <td className="py-2.5 text-right">{formatPercent(row.uptime)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
