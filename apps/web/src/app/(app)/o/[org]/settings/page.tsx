'use client';

import {
  auditLogPageSchema,
  deleteOrganizationSchema,
  memberPageSchema,
  organizationSchema,
  transferOwnershipSchema,
  updateOrganizationSchema,
} from '@sentinelapi/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Form } from '@/components/form';
import { useCurrentOrganization } from '@/components/organization-context';
import {
  Button,
  ErrorNotice,
  formatDate,
  Loading,
  PageHeader,
  Section,
  SelectField,
  TextField,
} from '@/components/ui';
import { api } from '@/lib/api';
import { organizationsQuery } from '@/lib/hooks';

const nameSchema = updateOrganizationSchema.pick({ name: true }).required();

function AuditLog({ base, organizationId }: { base: string; organizationId: string }) {
  const log = useInfiniteQuery({
    queryKey: ['audit', organizationId],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api('GET', `${base}/audit-logs?limit=20${pageParam && `&cursor=${pageParam}`}`, {
        schema: auditLogPageSchema,
      }),
    getNextPageParam: (page) => page.page.nextCursor,
  });
  return (
    <>
      {log.isPending && <Loading />}
      <ErrorNotice error={log.error} />
      <ul className="divide-y divide-line border-y border-line text-sm">
        {log.data?.pages
          .flatMap((page) => page.data)
          .map((entry) => (
            <li key={entry.id} className="flex flex-wrap justify-between gap-x-6 py-2">
              <code>{entry.action}</code>
              <span className="text-muted">
                {formatDate(entry.createdAt)}
                {entry.ipMasked && ` · ${entry.ipMasked}`}
              </span>
            </li>
          ))}
      </ul>
      {log.hasNextPage && (
        <Button
          kind="secondary"
          className="mt-4"
          pending={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
        >
          Show more
        </Button>
      )}
    </>
  );
}

export default function OrganizationSettingsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { organization, may } = useCurrentOrganization();
  const base = `/organizations/${organization.id}`;
  const reload = () => queryClient.invalidateQueries(organizationsQuery);
  const members = useQuery({
    queryKey: ['members', organization.id],
    queryFn: () => api('GET', `${base}/members?limit=100`, { schema: memberPageSchema }),
    enabled: may('org:delete'),
  });
  const candidates = members.data?.data.filter((member) => member.role !== 'OWNER') ?? [];

  if (!may('org:write')) {
    return (
      <>
        <PageHeader title="Organization settings" />
        <p className="text-sm text-muted">Only owners and admins can see these settings.</p>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Organization settings" />
      <Section title="Name">
        <Form
          key={organization.name}
          schema={nameSchema}
          defaultValues={{ name: organization.name }}
          submitLabel="Save"
          onSubmit={async (body) => {
            await api('PATCH', base, { body, schema: organizationSchema });
            await reload();
          }}
        >
          {({ register, formState: { errors } }) => (
            <TextField
              label="Organization name"
              error={errors.name?.message}
              {...register('name')}
            />
          )}
        </Form>
      </Section>
      <Section title="Audit log" description="Who changed what. Addresses are shortened.">
        <AuditLog base={base} organizationId={organization.id} />
      </Section>
      {may('org:delete') && (
        <>
          <Section title="Transfer ownership" description="You become an admin.">
            {candidates.length === 0 ? (
              <p className="text-sm text-muted">Invite someone first.</p>
            ) : (
              <Form
                schema={transferOwnershipSchema}
                defaultValues={{ userId: candidates[0]?.userId ?? '', password: '' }}
                submitLabel="Transfer ownership"
                danger
                onSubmit={async (body) => {
                  await api('POST', `${base}/transfer-ownership`, { body });
                  await queryClient.invalidateQueries();
                }}
              >
                {({ register, formState: { errors } }) => (
                  <>
                    <SelectField
                      label="New owner"
                      error={errors.userId?.message}
                      {...register('userId')}
                    >
                      {candidates.map((member) => (
                        <option key={member.userId} value={member.userId}>
                          {member.name} ({member.email})
                        </option>
                      ))}
                    </SelectField>
                    <TextField
                      label="Your password"
                      type="password"
                      autoComplete="current-password"
                      error={errors.password?.message}
                      {...register('password')}
                    />
                  </>
                )}
              </Form>
            )}
          </Section>
          <Section
            title="Delete organization"
            description="Everyone loses access at once, and you cannot restore it yourself."
          >
            <Form
              schema={deleteOrganizationSchema}
              defaultValues={{ confirmName: '' }}
              submitLabel="Delete organization"
              danger
              onSubmit={async (body) => {
                await api('DELETE', base, { body });
                router.replace('/o');
                await reload();
              }}
            >
              {({ register, formState: { errors } }) => (
                <TextField
                  label={`Type “${organization.name}” to confirm`}
                  autoComplete="off"
                  error={errors.confirmName?.message}
                  {...register('confirmName')}
                />
              )}
            </Form>
          </Section>
        </>
      )}
    </>
  );
}
