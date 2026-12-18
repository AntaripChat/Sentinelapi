'use client';

import {
  apiSpecSchema,
  scanSchema,
  targetResponseSchema,
  type FindingStatus,
} from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FilterBar } from '@/components/monitoring-parts';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import { FindingList, ScoreCard } from '@/components/security-parts';
import {
  Button,
  EmptyState,
  ErrorNotice,
  formatDate,
  Loading,
  PageHeader,
  Section,
} from '@/components/ui';
import { api } from '@/lib/api';
import { useFilters } from '@/lib/hooks';
import { findingsQuery, scansQuery, scoreQuery, specsQuery } from '@/lib/security';

const VIEWS: Record<string, { label: string; statuses: FindingStatus[] }> = {
  open: { label: 'Open', statuses: ['OPEN', 'ACKNOWLEDGED'] },
  decided: { label: 'Accepted or false positive', statuses: ['ACCEPTED_RISK', 'FALSE_POSITIVE'] },
  fixed: { label: 'Fixed', statuses: ['FIXED'] },
};
const MAX_SPEC_BYTES = 2_000_000;

function Scans() {
  const { organization, may } = useCurrentOrganization();
  const project = useCurrentProject();
  const { environment } = useFilters(project);
  const queryClient = useQueryClient();
  const [safeChecks, setSafeChecks] = useState(false);
  const org = organization.id;
  const scans = useQuery(scansQuery(org, project.id, environment.id));
  const target = useQuery({
    queryKey: ['target', environment.id],
    queryFn: () =>
      api('GET', `/environments/${environment.id}/target`, { org, schema: targetResponseSchema }),
  });
  const verified = Boolean(target.data?.target?.verifiedAt);
  const start = useMutation({
    mutationFn: () =>
      api('POST', `/projects/${project.id}/security-scans`, {
        org,
        body: { environmentId: environment.id, includeSafeChecks: safeChecks && verified },
        schema: scanSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['scans', environment.id] }),
  });
  const latest = scans.data?.data[0];
  const running = latest?.status === 'QUEUED' || latest?.status === 'RUNNING';
  // A finished scan changes findings and score.
  const finished = latest?.status === 'COMPLETED' ? latest.id : null;
  useEffect(() => {
    if (!finished) return;
    void queryClient.invalidateQueries({ queryKey: ['findings', environment.id] });
    void queryClient.invalidateQueries({ queryKey: ['security-score', environment.id] });
  }, [finished, environment.id, queryClient]);

  return (
    <Section
      title="Scans"
      description="Run by themselves every day and when your configuration changes."
    >
      <ErrorNotice error={scans.error ?? start.error} />
      {latest && (
        <p className="mb-4 text-sm" role="status">
          {running
            ? 'A scan is running…'
            : latest.status === 'FAILED'
              ? 'The last scan failed. Try again later.'
              : `Last scan ${formatDate(latest.completedAt)}: ${latest.checksRun} of 14 checks ran.`}
        </p>
      )}
      {may('scan:run') && (
        <div className="space-y-3">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              disabled={!verified}
              checked={safeChecks && verified}
              onChange={(event) => setSafeChecks(event.target.checked)}
            />
            <span>
              Include safe checks: up to five harmless requests to your host.
              {!verified && (
                <span className="block text-muted">
                  Needs a verified host in the project settings.
                </span>
              )}
            </span>
          </label>
          <Button pending={start.isPending || running} onClick={() => start.mutate()}>
            Scan now
          </Button>
        </div>
      )}
    </Section>
  );
}

function Specs() {
  const { organization, may } = useCurrentOrganization();
  const project = useCurrentProject();
  const { environment } = useFilters(project);
  const queryClient = useQueryClient();
  const [tooLarge, setTooLarge] = useState(false);
  const org = organization.id;
  const specs = useQuery(specsQuery(org, environment.id));
  const upload = useMutation({
    mutationFn: (content: string) =>
      api('POST', `/environments/${environment.id}/api-specs`, {
        org,
        body: { content },
        schema: apiSpecSchema,
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['specs', environment.id] }),
        queryClient.invalidateQueries({ queryKey: ['scans', environment.id] }),
      ]),
  });
  const current = specs.data?.data[0];
  return (
    <Section
      title="OpenAPI document"
      description="Lets four more checks run: authentication, weak schemes, validation and undocumented endpoints."
    >
      <ErrorNotice error={specs.error ?? upload.error} />
      {current ? (
        <p className="mb-4 text-sm">
          {current.title ?? 'Untitled'}, OpenAPI {current.openapiVersion}, {current.operations}{' '}
          operations.
          <span className="block text-muted">Uploaded {formatDate(current.createdAt)}</span>
        </p>
      ) : (
        <p className="mb-4 text-sm text-muted">None uploaded.</p>
      )}
      {may('scan:run') && (
        <label className="block text-sm">
          <span className="mb-1.5 block font-medium">Upload JSON or YAML, up to 2 MB</span>
          <input
            type="file"
            accept=".json,.yaml,.yml,application/json,application/yaml"
            disabled={upload.isPending}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              setTooLarge(false);
              if (!file) return;
              if (file.size > MAX_SPEC_BYTES) setTooLarge(true);
              else void file.text().then((content) => upload.mutate(content));
            }}
          />
        </label>
      )}
      {tooLarge && <p className="mt-2 text-sm text-danger">The file is larger than 2 MB.</p>}
      {upload.isSuccess && (
        <p className="mt-2 text-sm" role="status">
          Uploaded. A scan has started.
        </p>
      )}
      <p className="mt-3 text-sm text-muted">
        Example values are removed before the file is saved.
      </p>
    </Section>
  );
}

export default function SecurityPage() {
  const { organization } = useCurrentOrganization();
  const project = useCurrentProject();
  const { environment } = useFilters(project);
  const [view, setView] = useState<keyof typeof VIEWS>('open');
  const org = organization.id;
  const score = useQuery(scoreQuery(org, project.id, environment.id));
  const findings = useQuery(
    findingsQuery(org, project.id, environment.id, VIEWS[view]?.statuses ?? []),
  );
  const base = `/o/${organization.slug}/p/${project.slug}/security`;

  return (
    <>
      <PageHeader title="Security">
        <FilterBar project={project} onlyEnvironment />
      </PageHeader>
      <ErrorNotice error={score.error ?? findings.error} />
      {score.isPending && <Loading />}
      {score.data && <ScoreCard score={score.data} />}

      <section className="mt-10">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-medium">Findings</h2>
          <div
            role="group"
            aria-label="Show"
            className="flex gap-1 rounded-md border border-line p-1 text-sm"
          >
            {Object.entries(VIEWS).map(([key, { label }]) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                className={`rounded px-2.5 py-1 ${view === key ? 'bg-surface font-medium' : 'text-muted'}`}
                onClick={() => setView(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {findings.isPending && <Loading />}
        {findings.data?.data.length === 0 && (
          <EmptyState title={view === 'open' ? 'No open findings' : 'Nothing here'}>
            {view === 'open' && score.data?.score === null
              ? 'Nothing was checked yet.'
              : view === 'open'
                ? 'This does not mean the API is secure: see what was not checked above.'
                : undefined}
          </EmptyState>
        )}
        {findings.data && findings.data.data.length > 0 && (
          <FindingList findings={findings.data.data} base={base} />
        )}
      </section>

      <div className="mt-12">
        <Scans />
        <Specs />
      </div>
    </>
  );
}
