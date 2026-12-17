'use client';

import { endpointSchema } from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ErrorRateChart, LatencyChart, RequestsChart } from '@/components/charts';
import { FilterBar, SummaryTiles } from '@/components/monitoring-parts';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import { ErrorNotice, formatDate, Loading, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useFilters } from '@/lib/hooks';
import { eventsQuery, formatMs, metricsQuery } from '@/lib/monitoring';

export default function EndpointPage() {
  const { endpoint: id } = useParams<{ endpoint: string }>();
  const queryClient = useQueryClient();
  const { organization, may } = useCurrentOrganization();
  const project = useCurrentProject();
  const { period } = useFilters(project);
  const [failedOnly, setFailedOnly] = useState(false);
  const org = organization.id;

  const endpointQuery = {
    queryKey: ['endpoint', id],
    queryFn: () => api('GET', `/endpoints/${id}`, { org, schema: endpointSchema }),
  };
  const endpoint = useQuery(endpointQuery);
  // An endpoint belongs to one environment, so that one counts and not the filter.
  const environmentId = endpoint.data?.environmentId ?? '';
  const enabled = Boolean(endpoint.data);
  const metrics = useQuery({
    ...metricsQuery({ org, projectId: project.id, environmentId, endpointId: id, period }),
    enabled,
  });
  const events = useQuery({
    ...eventsQuery(org, project.id, { environmentId, endpointId: id, failedOnly }),
    enabled,
  });
  const mark = useMutation({
    mutationFn: (isSensitive: boolean) =>
      api('PATCH', `/endpoints/${id}`, { org, body: { isSensitive }, schema: endpointSchema }),
    onSuccess: (updated) => queryClient.setQueryData(endpointQuery.queryKey, updated),
  });

  if (endpoint.isPending) return <Loading />;
  if (endpoint.error) return <ErrorNotice error={endpoint.error} />;
  const { method, route, isSensitive, firstSeenAt } = endpoint.data;
  return (
    <>
      <PageHeader title={`${method} ${route}`}>
        <FilterBar project={project} onlyPeriod />
      </PageHeader>
      <div className="-mt-4 mb-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted">
        <span>First seen {formatDate(firstSeenAt)}</span>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={isSensitive}
            disabled={!may('project:write') || mark.isPending}
            onChange={(event) => mark.mutate(event.target.checked)}
          />
          Sensitive endpoint
        </label>
      </div>
      <ErrorNotice error={metrics.error ?? mark.error} />
      {metrics.data && (
        <div className="space-y-6">
          <SummaryTiles totals={metrics.data.totals} />
          <RequestsChart data={metrics.data} />
          <LatencyChart data={metrics.data} />
          <ErrorRateChart data={metrics.data} />
        </div>
      )}
      <section className="mt-10">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-medium">Latest requests</h2>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={failedOnly}
              onChange={(event) => setFailedOnly(event.target.checked)}
            />
            Failed only
          </label>
        </div>
        <ErrorNotice error={events.error} />
        {events.data?.data.length === 0 && (
          <p className="text-sm text-muted">None. Single requests are kept for a few days only.</p>
        )}
        {events.data && events.data.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-lg text-left text-sm tabular-nums">
              <thead className="text-muted">
                <tr>
                  <th className="py-2 pr-4 font-normal">Time</th>
                  <th className="py-2 pr-4 font-normal">Status</th>
                  <th className="py-2 pr-4 text-right font-normal">Duration</th>
                  <th className="py-2 font-normal">Request ID</th>
                </tr>
              </thead>
              <tbody>
                {events.data.data.map((event) => (
                  <tr key={event.id} className="border-t border-line">
                    <td className="py-2 pr-4">{formatDate(event.occurredAt)}</td>
                    <td className="py-2 pr-4">
                      {event.errorCategory === 'ABORTED' ? 'Aborted' : event.status}
                    </td>
                    <td className="py-2 pr-4 text-right">{formatMs(event.durationMs)}</td>
                    <td className="py-2">
                      <code>{event.correlationId ?? '–'}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
