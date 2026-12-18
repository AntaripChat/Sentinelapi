'use client';

import {
  environmentSchema,
  MAX_RAW_RETENTION_DAYS,
  projectSchema,
  updateProjectSchema,
} from '@sentinelapi/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Form } from '@/components/form';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import { TargetSettings } from '@/components/target-settings';
import {
  Button,
  Dialog,
  ENVIRONMENT_LABEL,
  ErrorNotice,
  PageHeader,
  Section,
  SelectField,
  TextField,
} from '@/components/ui';
import { api } from '@/lib/api';
import { projectsQuery } from '@/lib/hooks';

const DAYS = Array.from({ length: MAX_RAW_RETENTION_DAYS }, (_, i) => i + 1);
const nameSchema = updateProjectSchema.pick({ name: true }).required();

export default function ProjectSettingsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { organization, may } = useCurrentOrganization();
  const project = useCurrentProject();
  const [deleting, setDeleting] = useState(false);
  const org = organization.id;
  const reload = () => queryClient.invalidateQueries(projectsQuery(org));
  const editable = may('project:write');

  const updateEnvironment = useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      rawRetentionDays?: number;
      scanSchedule?: 'daily' | 'off';
    }) =>
      api('PATCH', `/environments/${id}`, {
        org,
        body,
        schema: environmentSchema,
      }),
    onSuccess: reload,
  });
  const remove = useMutation({
    mutationFn: () => api('DELETE', `/projects/${project.id}`, { org }),
    onSuccess: async () => {
      router.replace(`/o/${organization.slug}`);
      await reload();
    },
  });

  return (
    <>
      <PageHeader title="Project settings" />
      {editable ? (
        <Section title="Name">
          <Form
            key={project.name}
            schema={nameSchema}
            defaultValues={{ name: project.name }}
            submitLabel="Save"
            onSubmit={async (body) => {
              await api('PATCH', `/projects/${project.id}`, { org, body, schema: projectSchema });
              await reload();
            }}
          >
            {({ register, formState: { errors } }) => (
              <TextField label="Project name" error={errors.name?.message} {...register('name')} />
            )}
          </Form>
        </Section>
      ) : (
        <p className="mb-8 text-sm text-muted">Only owners and admins can change these settings.</p>
      )}
      <Section
        title="Uptime checks"
        description="We call your API regularly and tell you when it stops answering."
      >
        {project.environments.map((environment) => (
          <TargetSettings key={environment.id} environment={environment} />
        ))}
      </Section>
      <Section
        title="Security scans"
        description="A daily scan keeps findings up to date. Changes to your configuration start one anyway."
      >
        <div className="space-y-4">
          {project.environments.map((environment) => (
            <SelectField
              key={environment.id}
              label={ENVIRONMENT_LABEL[environment.type]}
              disabled={!editable || updateEnvironment.isPending}
              value={environment.scanSchedule}
              onChange={(event) =>
                updateEnvironment.mutate({
                  id: environment.id,
                  scanSchedule: event.target.value as 'daily' | 'off',
                })
              }
            >
              <option value="daily">Every day</option>
              <option value="off">Only when started by hand</option>
            </SelectField>
          ))}
        </div>
      </Section>
      <Section
        title="Data retention"
        description="How long individual requests are kept. Summaries are kept longer."
      >
        <div className="space-y-4">
          {project.environments.map((environment) => (
            <SelectField
              key={environment.id}
              label={ENVIRONMENT_LABEL[environment.type]}
              disabled={!editable || updateEnvironment.isPending}
              value={environment.rawRetentionDays}
              onChange={(event) =>
                updateEnvironment.mutate({
                  id: environment.id,
                  rawRetentionDays: Number(event.target.value),
                })
              }
            >
              {DAYS.map((days) => (
                <option key={days} value={days}>
                  {days} {days === 1 ? 'day' : 'days'}
                </option>
              ))}
            </SelectField>
          ))}
          <ErrorNotice error={updateEnvironment.error} />
        </div>
      </Section>
      {editable && (
        <Section title="Delete project" description="Its API keys stop working at once.">
          <Button kind="danger" onClick={() => setDeleting(true)}>
            Delete project
          </Button>
        </Section>
      )}
      <Dialog open={deleting} title={`Delete ${project.name}?`} onClose={() => setDeleting(false)}>
        <div className="space-y-5">
          <p className="text-sm text-muted">
            The project disappears now, and you cannot restore it yourself.
          </p>
          <ErrorNotice error={remove.error} />
          <div className="flex gap-3">
            <Button kind="danger" pending={remove.isPending} onClick={() => remove.mutate()}>
              Delete project
            </Button>
            <Button kind="secondary" onClick={() => setDeleting(false)}>
              Keep it
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
