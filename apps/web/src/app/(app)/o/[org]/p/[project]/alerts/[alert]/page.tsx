'use client';

import { alertDetailSchema, alertSchema } from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { ALERT_STATUS_LABEL, SeverityBadge } from '@/components/badges';
import { useCurrentOrganization } from '@/components/organization-context';
import { Button, ErrorNotice, formatDate, Loading, PageHeader, Section } from '@/components/ui';
import { api } from '@/lib/api';

const DELIVERY = {
  PENDING: 'Waiting',
  SENT: 'Sent',
  FAILED: 'Failed',
  SUPPRESSED: 'Not sent',
} as Record<string, string>;

export default function AlertPage() {
  const { alert: id } = useParams<{ alert: string }>();
  const queryClient = useQueryClient();
  const { organization, may } = useCurrentOrganization();
  const org = organization.id;
  const queryKey = ['alert', id];
  const { data, error, isPending } = useQuery({
    queryKey,
    queryFn: () => api('GET', `/alerts/${id}`, { org, schema: alertDetailSchema }),
  });
  const update = useMutation({
    mutationFn: (status: 'ACKNOWLEDGED' | 'RESOLVED') =>
      api('PATCH', `/alerts/${id}`, { org, body: { status }, schema: alertSchema }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ['alerts'] }),
      ]),
  });
  if (isPending) return <Loading />;
  if (error) return <ErrorNotice error={error} />;

  const times: [string, string | null][] = [
    ['Started', data.triggeredAt],
    ['Last seen', data.lastTriggeredAt],
    ['Acknowledged', data.acknowledgedAt],
    [data.resolvedAutomatically ? 'Resolved by itself' : 'Resolved', data.resolvedAt],
  ];
  return (
    <>
      <PageHeader title={data.title}>
        {may('alert:ack') && data.status !== 'RESOLVED' && (
          <div className="flex gap-3">
            {data.status === 'OPEN' && (
              <Button disabled={update.isPending} onClick={() => update.mutate('ACKNOWLEDGED')}>
                Acknowledge
              </Button>
            )}
            <Button
              kind="secondary"
              disabled={update.isPending}
              onClick={() => update.mutate('RESOLVED')}
            >
              Resolve
            </Button>
          </div>
        )}
      </PageHeader>
      <ErrorNotice error={update.error} />
      <div className="mb-8 flex gap-6 text-sm">
        <SeverityBadge severity={data.severity} />
        <span>{ALERT_STATUS_LABEL[data.status]}</span>
      </div>
      <Section title="Why it fired">
        <p>{data.reason}</p>
      </Section>
      <Section title="Timeline">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          {times.map(
            ([label, at]) =>
              at && (
                <div key={label} className="contents">
                  <dt className="text-muted">{label}</dt>
                  <dd>{formatDate(at)}</dd>
                </div>
              ),
          )}
        </dl>
      </Section>
      <Section title="Evidence" description="What was measured, exactly as it was saved.">
        <pre className="overflow-x-auto rounded-md border border-line bg-surface p-3 text-xs">
          {JSON.stringify(data.evidence, null, 2)}
        </pre>
      </Section>
      <Section title="Notifications">
        {data.deliveries.length === 0 && <p className="text-sm text-muted">Nobody was notified.</p>}
        <ul className="divide-y divide-line text-sm">
          {data.deliveries.map((delivery) => (
            <li key={delivery.id} className="flex flex-wrap justify-between gap-x-6 py-2">
              <span>
                {delivery.recipient}
                <span className="text-muted">
                  {delivery.type === 'IN_APP' ? ' in the app' : ' by email'}
                </span>
              </span>
              <span className="text-muted">
                {DELIVERY[delivery.status] ?? delivery.status}
                {delivery.sentAt && `, ${formatDate(delivery.sentAt)}`}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
