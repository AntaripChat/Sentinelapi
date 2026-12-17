'use client';

import { useQuery } from '@tanstack/react-query';
import { ErrorRateChart, LatencyChart, RequestsChart } from '@/components/charts';
import { FilterBar, SetupHint, useLimits, UptimeStrip } from '@/components/monitoring-parts';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import { ErrorNotice, Loading, PageHeader } from '@/components/ui';
import { useFilters } from '@/lib/hooks';
import { metricsQuery, uptimeQuery } from '@/lib/monitoring';

export default function MonitoringPage() {
  const { organization } = useCurrentOrganization();
  const project = useCurrentProject();
  const { environment, period } = useFilters(project);
  const org = organization.id;
  const limits = useLimits(project, environment.id);
  const metrics = useQuery(
    metricsQuery({ org, projectId: project.id, environmentId: environment.id, period }),
  );
  const uptime = useQuery(uptimeQuery(org, environment.id, period));
  const neverSeen = !environment.lastSeenAt && metrics.data?.series.length === 0;

  return (
    <>
      <PageHeader title="Monitoring">
        <FilterBar project={project} />
      </PageHeader>
      <ErrorNotice error={metrics.error} />
      {metrics.isPending && <Loading />}
      {neverSeen && <SetupHint project={project} />}
      {metrics.data && !neverSeen && (
        <div className={`space-y-6 ${metrics.isPlaceholderData ? 'opacity-60' : ''}`}>
          <RequestsChart data={metrics.data} />
          <LatencyChart data={metrics.data} limits={limits} />
          <ErrorRateChart data={metrics.data} limits={limits} />
          {uptime.data && <UptimeStrip uptime={uptime.data} />}
        </div>
      )}
    </>
  );
}
