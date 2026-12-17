'use client';

import { createProjectSchema, projectSchema } from '@sentinelapi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { HealthBadge } from '@/components/badges';
import { Form } from '@/components/form';
import { useCurrentOrganization } from '@/components/organization-context';
import {
  Button,
  Dialog,
  EmptyState,
  ErrorNotice,
  formatDate,
  Loading,
  PageHeader,
  TextField,
} from '@/components/ui';
import { api } from '@/lib/api';
import { projectsQuery } from '@/lib/hooks';
import { healthQuery } from '@/lib/monitoring';

/** The most important state of all environments. */
function ProjectState({ org, projectId }: { org: string; projectId: string }) {
  const states = useQuery(healthQuery(org, projectId)).data?.data.map((e) => e.state);
  const worst = (['DOWN', 'DEGRADED', 'SILENT', 'HEALTHY', 'NO_DATA'] as const).find((state) =>
    states?.includes(state),
  );
  return worst ? <HealthBadge state={worst} /> : null;
}

export default function ProjectsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { organization, may } = useCurrentOrganization();
  const [creating, setCreating] = useState(false);
  const { data, error, isPending } = useQuery(projectsQuery(organization.id));

  return (
    <>
      <PageHeader title="Projects">
        {may('project:write') && <Button onClick={() => setCreating(true)}>New project</Button>}
      </PageHeader>
      {isPending && <Loading />}
      <ErrorNotice error={error} />
      {data?.data.length === 0 && (
        <EmptyState title="No projects yet">
          {may('project:write')
            ? 'Create one project for each API you want to monitor.'
            : 'Ask an owner or admin to create one.'}
        </EmptyState>
      )}
      {data && data.data.length > 0 && (
        <ul className="divide-y divide-line border-y border-line">
          {data.data.map((project) => (
            <li key={project.id}>
              <Link
                href={`/o/${organization.slug}/p/${project.slug}`}
                className="flex items-center justify-between gap-4 px-2 py-4 hover:bg-surface"
              >
                <span className="min-w-0">
                  <span className="font-medium">{project.name}</span>
                  <span className="mt-1 block text-sm text-muted">
                    {project.description ?? `Created ${formatDate(project.createdAt)}`}
                  </span>
                </span>
                <ProjectState org={organization.id} projectId={project.id} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={creating} title="New project" onClose={() => setCreating(false)}>
        <Form
          schema={createProjectSchema}
          defaultValues={{ name: '' }}
          submitLabel="Create project"
          onSubmit={async (body) => {
            const project = await api('POST', '/projects', {
              org: organization.id,
              body,
              schema: projectSchema,
            });
            await queryClient.invalidateQueries(projectsQuery(organization.id));
            router.push(`/o/${organization.slug}/p/${project.slug}`);
          }}
        >
          {({ register, formState: { errors } }) => (
            <TextField label="Name" error={errors.name?.message} {...register('name')} />
          )}
        </Form>
      </Dialog>
    </>
  );
}
