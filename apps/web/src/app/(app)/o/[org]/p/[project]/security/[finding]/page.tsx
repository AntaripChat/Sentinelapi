'use client';

import { findingDetailSchema, type FindingDetail } from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { SeverityBadge } from '@/components/badges';
import { useCurrentOrganization } from '@/components/organization-context';
import {
  Button,
  ErrorNotice,
  formatDate,
  Loading,
  PageHeader,
  Section,
  TextField,
} from '@/components/ui';
import { api } from '@/lib/api';
import { FINDING_STATUS_LABEL, findingQuery, SOURCE_LABEL } from '@/lib/security';

type Decision = 'ACKNOWLEDGED' | 'ACCEPTED_RISK' | 'FALSE_POSITIVE' | 'OPEN';

function Decide({ finding }: { finding: FindingDetail }) {
  const { organization } = useCurrentOrganization();
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: (status: Decision) =>
      api('PATCH', `/security/findings/${finding.id}`, {
        org: organization.id,
        body: { status, ...(note.trim() && { note: note.trim() }) },
        schema: findingDetailSchema,
      }),
    onSuccess: (updated) => {
      setNote('');
      queryClient.setQueryData(['finding', finding.id], updated);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['findings'] }),
        queryClient.invalidateQueries({ queryKey: ['security-score'] }),
      ]);
    },
  });
  if (finding.status === 'FIXED') {
    return (
      <p className="text-sm text-muted">
        The last scan no longer found this. It reopens if it comes back.
      </p>
    );
  }
  const live = finding.status === 'OPEN' || finding.status === 'ACKNOWLEDGED';
  return (
    <div className="space-y-4">
      {live && (
        <TextField
          label="Reason"
          hint="Needed for an accepted risk or a false positive, so others can follow the decision."
          value={note}
          maxLength={500}
          onChange={(event) => setNote(event.target.value)}
        />
      )}
      <ErrorNotice error={save.error} />
      <div className="flex flex-wrap gap-3">
        {finding.status === 'OPEN' && (
          <Button pending={save.isPending} onClick={() => save.mutate('ACKNOWLEDGED')}>
            Acknowledge
          </Button>
        )}
        {live && (
          <>
            <Button
              kind="secondary"
              disabled={!note.trim() || save.isPending}
              onClick={() => save.mutate('ACCEPTED_RISK')}
            >
              Accept the risk
            </Button>
            <Button
              kind="secondary"
              disabled={!note.trim() || save.isPending}
              onClick={() => save.mutate('FALSE_POSITIVE')}
            >
              Not a problem
            </Button>
          </>
        )}
        {!live && (
          <Button kind="secondary" pending={save.isPending} onClick={() => save.mutate('OPEN')}>
            Reopen
          </Button>
        )}
      </div>
    </div>
  );
}

export default function FindingPage() {
  const { finding: id } = useParams<{ finding: string }>();
  const { organization, may } = useCurrentOrganization();
  const { data, error, isPending } = useQuery(findingQuery(organization.id, id));
  if (isPending) return <Loading />;
  if (error) return <ErrorNotice error={error} />;
  const where = data.endpoint
    ? `${data.endpoint.method} ${data.endpoint.route}`
    : (data.affectedConfig ?? 'Whole API');
  return (
    <>
      <PageHeader title={data.title} />
      <div className="-mt-4 mb-8 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <SeverityBadge severity={data.severity} />
        <span>{FINDING_STATUS_LABEL[data.status]}</span>
        <code className="text-muted">{where}</code>
        <span className="text-muted">{data.ruleId}</span>
      </div>
      <Section title="What was found" description={SOURCE_LABEL[data.source]}>
        <p>{data.description}</p>
        <pre className="mt-4 overflow-x-auto rounded-md border border-line bg-surface p-3 text-xs">
          {JSON.stringify(data.evidence, null, 2)}
        </pre>
      </Section>
      <Section title="Why it matters">
        <p>{data.impact}</p>
      </Section>
      <Section title="How to fix it">
        <p className="whitespace-pre-wrap">{data.remediation.split('\n\n')[0]}</p>
        {data.remediation.includes('\n\n') && (
          <pre className="mt-4 overflow-x-auto rounded-md border border-line bg-surface p-3 text-xs">
            {data.remediation.split('\n\n').slice(1).join('\n\n')}
          </pre>
        )}
      </Section>
      <Section title="History">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt className="text-muted">First found</dt>
          <dd>{formatDate(data.detectedAt)}</dd>
          <dt className="text-muted">Last seen</dt>
          <dd>{formatDate(data.lastSeenAt)}</dd>
          {data.resolvedAt && (
            <>
              <dt className="text-muted">Fixed</dt>
              <dd>{formatDate(data.resolvedAt)}</dd>
            </>
          )}
          {data.statusNote && (
            <>
              <dt className="text-muted">Reason</dt>
              <dd>{data.statusNote}</dd>
            </>
          )}
        </dl>
      </Section>
      {may('finding:update') && (
        <Section title="Decide">
          <Decide finding={data} />
        </Section>
      )}
    </>
  );
}
