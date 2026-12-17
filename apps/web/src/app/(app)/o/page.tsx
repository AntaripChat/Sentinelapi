'use client';

import { createOrganizationSchema, organizationSchema } from '@sentinelapi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { Form } from '@/components/form';
import { ErrorNotice, Loading, PageHeader, ROLE_LABEL, Section, TextField } from '@/components/ui';
import { api } from '@/lib/api';
import { organizationsQuery } from '@/lib/hooks';

export default function OrganizationsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data, error, isPending } = useQuery(organizationsQuery);
  const organizations = data?.data ?? [];

  return (
    <AppShell>
      <PageHeader title="Organizations" />
      {isPending && <Loading />}
      <ErrorNotice error={error} />
      {organizations.length > 0 && (
        <ul className="mb-10 divide-y divide-line border-y border-line">
          {organizations.map((organization) => (
            <li key={organization.id}>
              <Link
                href={`/o/${organization.slug}`}
                className="flex items-center justify-between gap-4 px-2 py-3 hover:bg-surface"
              >
                <span className="truncate font-medium">{organization.name}</span>
                <span className="text-sm text-muted">{ROLE_LABEL[organization.role]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {data && (
        <Section
          title={organizations.length ? 'New organization' : 'Create your first organization'}
          description="Projects and team members belong to an organization."
        >
          <Form
            schema={createOrganizationSchema}
            defaultValues={{ name: '' }}
            submitLabel="Create organization"
            onSubmit={async (body) => {
              const created = await api('POST', '/organizations', {
                body,
                schema: organizationSchema,
              });
              await queryClient.invalidateQueries(organizationsQuery);
              router.push(`/o/${created.slug}`);
            }}
          >
            {({ register, formState: { errors } }) => (
              <TextField label="Name" error={errors.name?.message} {...register('name')} />
            )}
          </Form>
        </Section>
      )}
    </AppShell>
  );
}
