'use client';

import { preferencesSchema, SEVERITIES, type Preference, type Severity } from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCurrentOrganization } from '@/components/organization-context';
import { Button, ErrorNotice, formatDate, Loading, PageHeader, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { notificationsQuery } from '@/lib/hooks';

const CATEGORY = {
  HEALTH: 'Health: downtime, errors, slow responses',
  SECURITY: 'Security findings',
  THREAT: 'Suspicious traffic',
  ABUSE: 'Abuse limits',
} as const;

function Preferences() {
  const { organization } = useCurrentOrganization();
  const queryClient = useQueryClient();
  const org = organization.id;
  const path = '/me/notification-preferences';
  const queryKey = ['preferences', org];
  const { data, error } = useQuery({
    queryKey,
    queryFn: () => api('GET', path, { org, schema: preferencesSchema }),
  });
  const save = useMutation({
    mutationFn: (changed: Preference) =>
      api('PUT', path, {
        org,
        body: { data: data?.data.map((p) => (p.category === changed.category ? changed : p)) },
        schema: preferencesSchema,
      }),
    onSuccess: (saved) => queryClient.setQueryData(queryKey, saved),
  });
  // Rules for the other categories arrive with later versions.
  const visible = data?.data.filter((preference) => preference.category === 'HEALTH') ?? [];
  return (
    <Section title="Your settings" description={`Only for you, and only for ${organization.name}.`}>
      <ErrorNotice error={error ?? save.error} />
      {visible.map((preference) => (
        <fieldset key={preference.category} disabled={save.isPending} className="space-y-3">
          <legend className="mb-2 text-sm font-medium">{CATEGORY[preference.category]}</legend>
          {(['inApp', 'email'] as const).map((channel) => (
            <label key={channel} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={preference[channel]}
                onChange={(event) =>
                  save.mutate({ ...preference, [channel]: event.target.checked })
                }
              />
              {channel === 'inApp' ? 'Show in the app' : 'Send me an email'}
            </label>
          ))}
          <label className="flex items-center gap-2 text-sm">
            From severity
            <select
              className="rounded-md border border-line bg-surface px-2 py-1"
              value={preference.minSeverity}
              onChange={(event) =>
                save.mutate({ ...preference, minSeverity: event.target.value as Severity })
              }
            >
              {SEVERITIES.map((severity) => (
                <option key={severity} value={severity}>
                  {severity.charAt(0) + severity.slice(1).toLowerCase()}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      ))}
    </Section>
  );
}

export default function NotificationsPage() {
  const { organization } = useCurrentOrganization();
  const queryClient = useQueryClient();
  const org = organization.id;
  const query = notificationsQuery(org);
  const { data, error, isPending } = useQuery(query);
  const markRead = useMutation({
    mutationFn: () => api('POST', '/notifications/mark-read', { org, body: {} }),
    onSettled: () => queryClient.invalidateQueries(query),
  });
  return (
    <>
      <PageHeader title="Notifications">
        {data && data.unread > 0 && (
          <Button kind="secondary" pending={markRead.isPending} onClick={() => markRead.mutate()}>
            Mark all as read
          </Button>
        )}
      </PageHeader>
      <Section title="Latest">
        {isPending && <Loading />}
        <ErrorNotice error={error ?? markRead.error} />
        {data?.data.length === 0 && <p className="text-sm text-muted">Nothing yet.</p>}
        <ul className="divide-y divide-line">
          {data?.data.map((item) => (
            <li key={item.id} className="py-3 text-sm first:pt-0">
              <p className="font-medium">
                {item.title}
                {!item.readAt && <span className="text-accent"> · New</span>}
              </p>
              <p className="mt-1 text-muted">{item.body.split('\n')[0]}</p>
              <p className="mt-1 text-muted">{formatDate(item.createdAt)}</p>
            </li>
          ))}
        </ul>
      </Section>
      <Preferences />
    </>
  );
}
