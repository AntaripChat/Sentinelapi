'use client';

import type { endpointListSchema } from '@sentinelapi/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import { FilterBar, SetupHint } from '@/components/monitoring-parts';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import { ErrorNotice, Loading, PageHeader, TextField } from '@/components/ui';
import { useFilters } from '@/lib/hooks';
import { endpointsQuery, formatCount, formatMs, formatPercent } from '@/lib/monitoring';

type Row = z.infer<typeof endpointListSchema>['data'][number];

const COLUMNS = {
  requests: { label: 'Requests', show: (row: Row) => formatCount(row.requests) },
  errorRate: { label: 'Error rate', show: (row: Row) => formatPercent(row.errorRate) },
  avgMs: { label: 'Average', show: (row: Row) => formatMs(row.avgMs) },
  p95Ms: { label: 'P95', show: (row: Row) => formatMs(row.p95Ms) },
  p99Ms: { label: 'P99', show: (row: Row) => formatMs(row.p99Ms) },
} as const;
type Column = keyof typeof COLUMNS;
const KEYS = Object.keys(COLUMNS) as Column[];

export default function EndpointsPage() {
  const { organization } = useCurrentOrganization();
  const project = useCurrentProject();
  const { environment, period } = useFilters(project);
  const [sort, setSort] = useState<{ by: Column; ascending: boolean }>({
    by: 'requests',
    ascending: false,
  });
  const [search, setSearch] = useState('');
  const { data, error, isPending } = useQuery(
    endpointsQuery({
      org: organization.id,
      projectId: project.id,
      environmentId: environment.id,
      period,
    }),
  );
  const rows = (data?.data ?? [])
    .filter((row) => `${row.method} ${row.route}`.toLowerCase().includes(search.toLowerCase()))
    .toSorted((a, b) => {
      // Endpoints without data always go last, whatever the direction.
      const [x, y] = [a[sort.by], b[sort.by]];
      if (x === null || y === null) return Number(x === null) - Number(y === null);
      return sort.ascending ? x - y : y - x;
    });
  const filters = `env=${environment.type.toLowerCase()}&range=${period}`;

  return (
    <>
      <PageHeader title="Endpoints">
        <FilterBar project={project} />
      </PageHeader>
      <ErrorNotice error={error} />
      {isPending && <Loading />}
      {data?.data.length === 0 && <SetupHint project={project} />}
      {data && data.data.length > 0 && (
        <>
          <div className="mb-5 max-w-sm">
            <TextField
              label="Search"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-2xl text-left text-sm tabular-nums">
              <thead className="text-muted">
                <tr>
                  <th className="py-2 pr-4 font-normal">Endpoint</th>
                  {KEYS.map((key) => {
                    const active = sort.by === key;
                    const direction = sort.ascending ? 'ascending' : 'descending';
                    return (
                      <th
                        key={key}
                        aria-sort={active ? direction : 'none'}
                        className="py-2 pl-4 text-right font-normal"
                      >
                        <button
                          type="button"
                          className={`hover:text-ink ${active ? 'font-medium text-ink' : ''}`}
                          onClick={() =>
                            setSort({ by: key, ascending: active ? !sort.ascending : false })
                          }
                        >
                          {COLUMNS[key].label}
                          <span aria-hidden>{active ? (sort.ascending ? ' ↑' : ' ↓') : ''}</span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t border-line hover:bg-surface">
                    <th className="py-2.5 pr-4 font-normal">
                      <Link
                        href={`/o/${organization.slug}/p/${project.slug}/endpoints/${row.id}?${filters}`}
                        className="underline decoration-line underline-offset-4"
                      >
                        <code>
                          {row.method} {row.route}
                        </code>
                      </Link>
                      {row.isSensitive && <span className="ml-2 text-muted">Sensitive</span>}
                    </th>
                    {KEYS.map((key) => (
                      <td key={key} className="py-2.5 pl-4 text-right">
                        {COLUMNS[key].show(row)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && (
              <p className="py-8 text-center text-sm text-muted">No endpoint matches.</p>
            )}
          </div>
          <p className="mt-4 text-sm text-muted">
            <code>__unmatched__</code> collects requests to addresses your API does not have.
          </p>
        </>
      )}
    </>
  );
}
