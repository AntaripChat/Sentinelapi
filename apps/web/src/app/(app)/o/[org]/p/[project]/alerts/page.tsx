'use client';

import {
  alertRuleSchema,
  channelSchema,
  createChannelSchema,
  RULE_LIMITS,
  RULE_TYPES,
  SEVERITIES,
  type AlertRule,
  type RuleType,
} from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { SeverityBadge } from '@/components/badges';
import { Form } from '@/components/form';
import { AlertList } from '@/components/monitoring-parts';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import {
  Button,
  Dialog,
  EmptyState,
  ENVIRONMENT_LABEL,
  ErrorNotice,
  Loading,
  PageHeader,
  Section,
  SelectField,
  TextField,
} from '@/components/ui';
import { alertRulesQuery, alertsQuery, channelsQuery, RULE_TEXT } from '@/lib/alerts';
import { api } from '@/lib/api';

const isRuleType = (type: string): type is RuleType =>
  (RULE_TYPES as readonly string[]).includes(type);

function describe(rule: AlertRule): string {
  if (!isRuleType(rule.type)) return rule.type;
  const { unit, factor } = RULE_TEXT[rule.type];
  const value = `${Number((rule.threshold * factor).toFixed(2))} ${unit}`.replace(' %', '%');
  if (rule.type === 'DOWNTIME') return `${value} failed in a row`;
  if (rule.type === 'CRITICAL_FINDING') return 'While any critical finding is open';
  if (rule.type === 'VOLUME_CHANGE') return `Less than ${value} of normal in an hour`;
  return `Over ${value} for ${rule.windowSeconds / 60} minutes`;
}

/** Forms hold text. The numbers are checked against the limits of the rule type. */
const ruleFormSchema = z
  .object({
    type: z.enum(RULE_TYPES),
    name: z.string().trim().min(2, 'Use at least 2 characters').max(120),
    environmentId: z.string(),
    severity: z.enum(SEVERITIES),
    threshold: z.coerce.number<string>(),
    windowSeconds: z.coerce.number<string>(),
    channelId: z.string(),
  })
  .superRefine((rule, ctx) => {
    const { factor } = RULE_TEXT[rule.type];
    const { min, max } = RULE_LIMITS[rule.type];
    const value = rule.threshold / factor;
    if (!(value >= min && value <= max)) {
      const message = `Enter a number from ${min * factor} to ${max * factor}`;
      ctx.addIssue({ code: 'custom', path: ['threshold'], message });
    }
  });

function RuleForm({ rule, onDone }: { rule: AlertRule | null; onDone: () => void }) {
  const { organization } = useCurrentOrganization();
  const project = useCurrentProject();
  const queryClient = useQueryClient();
  const org = organization.id;
  const channels = useQuery(channelsQuery(org)).data?.data ?? [];
  const type: RuleType = rule && isRuleType(rule.type) ? rule.type : 'ERROR_RATE';
  const threshold = (rule?.threshold ?? 0.05) * RULE_TEXT[type].factor;

  return (
    <Form
      schema={ruleFormSchema}
      defaultValues={{
        type,
        name: rule?.name ?? '',
        environmentId: rule?.environmentId ?? '',
        severity: rule?.severity ?? 'HIGH',
        threshold: String(Number(threshold.toFixed(2))),
        windowSeconds: String(rule?.windowSeconds ?? 300),
        channelId: rule?.channelIds[0] ?? '',
      }}
      submitLabel={rule ? 'Save rule' : 'Create rule'}
      onSubmit={async ({ type: chosen, channelId, ...values }) => {
        const { windows } = RULE_LIMITS[chosen];
        const body = {
          name: values.name,
          severity: values.severity,
          environmentId: values.environmentId || null,
          threshold: values.threshold / RULE_TEXT[chosen].factor,
          windowSeconds: windows.includes(values.windowSeconds) ? values.windowSeconds : windows[0],
          // Keeps further channels that were attached through the API.
          channelIds: [channelId, ...(rule?.channelIds.slice(1) ?? [])].filter(Boolean),
        };
        if (rule) {
          await api('PATCH', `/alert-rules/${rule.id}`, { org, body, schema: alertRuleSchema });
        } else {
          const created = { ...body, type: chosen, projectId: project.id };
          await api('POST', '/alert-rules', { org, body: created, schema: alertRuleSchema });
        }
        await queryClient.invalidateQueries(alertRulesQuery(org, project.id));
        onDone();
      }}
    >
      {({ register, watch, formState: { errors } }) => {
        const chosen = watch('type');
        const { windows } = RULE_LIMITS[chosen];
        return (
          <>
            {!rule && (
              <SelectField label="Watch for" {...register('type')}>
                {RULE_TYPES.filter((value) => value !== 'CRITICAL_FINDING').map((value) => (
                  <option key={value} value={value}>
                    {RULE_TEXT[value].label}
                  </option>
                ))}
              </SelectField>
            )}
            <TextField label="Name" error={errors.name?.message} {...register('name')} />
            {chosen !== 'CRITICAL_FINDING' && (
              <TextField
                label={RULE_TEXT[chosen].threshold}
                inputMode="decimal"
                error={errors.threshold?.message}
                {...register('threshold')}
              />
            )}
            {windows.length > 1 && (
              <SelectField label="Measured over" {...register('windowSeconds')}>
                {windows.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds / 60} minutes
                  </option>
                ))}
              </SelectField>
            )}
            <SelectField label="Environment" {...register('environmentId')}>
              <option value="">All environments</option>
              {project.environments.map((environment) => (
                <option key={environment.id} value={environment.id}>
                  {ENVIRONMENT_LABEL[environment.type]}
                </option>
              ))}
            </SelectField>
            <SelectField label="Severity" {...register('severity')}>
              {SEVERITIES.map((severity) => (
                <option key={severity} value={severity}>
                  {severity.charAt(0) + severity.slice(1).toLowerCase()}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Also send to"
              hint="Team members are notified by their own settings."
              {...register('channelId')}
            >
              <option value="">Nobody else</option>
              {channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  {channel.name}
                </option>
              ))}
            </SelectField>
          </>
        );
      }}
    </Form>
  );
}

function Rules() {
  const { organization, may } = useCurrentOrganization();
  const project = useCurrentProject();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<AlertRule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AlertRule | null>(null);
  const org = organization.id;
  const query = alertRulesQuery(org, project.id);
  const { data, error, isPending } = useQuery(query);
  const reload = () => queryClient.invalidateQueries(query);
  const toggle = useMutation({
    mutationFn: (rule: AlertRule) =>
      api('PATCH', `/alert-rules/${rule.id}`, {
        org,
        body: { enabled: !rule.enabled },
        schema: alertRuleSchema,
      }),
    onSettled: reload,
  });
  const remove = useMutation({
    mutationFn: (rule: AlertRule) => api('DELETE', `/alert-rules/${rule.id}`, { org }),
    onSuccess: () => setDeleting(null),
    onSettled: reload,
  });
  const editable = may('alert_rule:write');

  return (
    <Section title="Rules" description="Checked every minute.">
      {isPending && <Loading />}
      <ErrorNotice error={error ?? toggle.error ?? remove.error} />
      <ul className="divide-y divide-line border-y border-line">
        {data?.data.map((rule) => (
          <li key={rule.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="text-sm font-medium">
                {rule.name}
                {!rule.enabled && <span className="text-muted"> (off)</span>}
              </p>
              <p className="text-sm text-muted">{describe(rule)}</p>
              <SeverityBadge severity={rule.severity} />
            </div>
            {editable && (
              <div className="flex gap-2">
                <Button
                  kind="secondary"
                  disabled={toggle.isPending}
                  onClick={() => toggle.mutate(rule)}
                >
                  {rule.enabled ? 'Turn off' : 'Turn on'}
                  <span className="sr-only"> {rule.name}</span>
                </Button>
                <Button kind="secondary" onClick={() => setEditing(rule)}>
                  Edit<span className="sr-only"> {rule.name}</span>
                </Button>
                <Button kind="danger" onClick={() => setDeleting(rule)}>
                  Delete<span className="sr-only"> {rule.name}</span>
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <Button kind="secondary" className="mt-4" onClick={() => setEditing('new')}>
          New rule
        </Button>
      )}
      <Dialog
        open={editing !== null}
        title={editing === 'new' ? 'New rule' : 'Edit rule'}
        onClose={() => setEditing(null)}
      >
        <RuleForm rule={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
      </Dialog>
      <Dialog
        open={deleting !== null}
        title={`Delete “${deleting?.name ?? ''}”?`}
        onClose={() => setDeleting(null)}
      >
        <div className="space-y-5">
          <p className="text-sm text-muted">
            Its open alerts are closed. To pause a rule, turn it off instead.
          </p>
          <div className="flex gap-3">
            <Button
              kind="danger"
              pending={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting)}
            >
              Delete rule
            </Button>
            <Button kind="secondary" onClick={() => setDeleting(null)}>
              Keep it
            </Button>
          </div>
        </div>
      </Dialog>
    </Section>
  );
}

const channelFormSchema = z.object({
  name: createChannelSchema.shape.name,
  recipients: z
    .string()
    .transform((text) => text.split(/[\s,;]+/).filter(Boolean))
    .pipe(z.array(z.email('One of the addresses is not valid')).min(1, 'Enter an address').max(20)),
});

function Channels() {
  const { organization, may } = useCurrentOrganization();
  const queryClient = useQueryClient();
  const org = organization.id;
  const query = channelsQuery(org);
  const { data, error } = useQuery(query);
  const reload = () => queryClient.invalidateQueries(query);
  const test = useMutation({
    mutationFn: (id: string) => api('POST', `/notification-channels/${id}/test`, { org }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/notification-channels/${id}`, { org }),
    onSettled: reload,
  });
  if (!may('channel:write')) return null;
  return (
    <Section
      title="Shared addresses"
      description="For people or mailboxes outside the team. Choose them in a rule."
    >
      <ErrorNotice error={error ?? test.error ?? remove.error} />
      <ul className="divide-y divide-line">
        {data?.data.map((channel) => (
          <li key={channel.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{channel.name}</p>
              <p className="text-sm break-words text-muted">{channel.recipients.join(', ')}</p>
            </div>
            <div className="flex gap-2">
              <Button
                kind="secondary"
                disabled={test.isPending}
                onClick={() => test.mutate(channel.id)}
              >
                {test.isSuccess && test.variables === channel.id ? 'Test sent' : 'Send test'}
              </Button>
              <Button kind="danger" onClick={() => remove.mutate(channel.id)}>
                Delete<span className="sr-only"> {channel.name}</span>
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-5">
        <Form
          schema={channelFormSchema}
          defaultValues={{ name: '', recipients: '' }}
          submitLabel="Add addresses"
          resetAfter
          onSubmit={async (values) => {
            const body = { ...values, type: 'EMAIL' };
            await api('POST', '/notification-channels', { org, body, schema: channelSchema });
            await reload();
          }}
        >
          {({ register, formState: { errors } }) => (
            <>
              <TextField label="Name" error={errors.name?.message} {...register('name')} />
              <TextField
                label="Email addresses"
                hint="Separate several with commas."
                error={errors.recipients?.message}
                {...register('recipients')}
              />
            </>
          )}
        </Form>
      </div>
    </Section>
  );
}

export default function AlertsPage() {
  const { organization } = useCurrentOrganization();
  const project = useCurrentProject();
  const base = `/o/${organization.slug}/p/${project.slug}/alerts`;
  const live = useQuery(alertsQuery(organization.id, project.id, ['OPEN', 'ACKNOWLEDGED']));
  const past = useQuery(alertsQuery(organization.id, project.id, ['RESOLVED']));
  return (
    <>
      <PageHeader title="Alerts" />
      <ErrorNotice error={live.error} />
      {live.isPending && <Loading />}
      {live.data &&
        (live.data.data.length > 0 ? (
          <AlertList alerts={live.data.data} base={base} />
        ) : (
          <EmptyState title="No open alerts" />
        ))}
      {past.data && past.data.data.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-3 font-medium">Resolved</h2>
          <AlertList alerts={past.data.data} base={base} />
        </section>
      )}
      <div className="mt-12">
        <Rules />
        <Channels />
      </div>
    </>
  );
}
