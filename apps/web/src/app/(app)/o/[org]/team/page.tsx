'use client';

import {
  createInvitationSchema,
  grantableRoles,
  invitationPageSchema,
  invitationSchema,
  manageableRoles,
  memberPageSchema,
  userSchema,
  type Member,
  type OrgRole,
} from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Form } from '@/components/form';
import { useCurrentOrganization } from '@/components/organization-context';
import {
  Button,
  Dialog,
  ErrorNotice,
  formatDate,
  Loading,
  PageHeader,
  ROLE_LABEL,
  Section,
  SelectField,
  TextField,
} from '@/components/ui';
import { api } from '@/lib/api';
import { organizationsQuery } from '@/lib/hooks';

export default function TeamPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { organization, may } = useCurrentOrganization();
  const [removing, setRemoving] = useState<Member | null>(null);
  const base = `/organizations/${organization.id}`;
  const membersKey = ['members', organization.id];
  const invitationsKey = ['invitations', organization.id];

  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api('GET', '/me', { schema: userSchema }),
  });
  const members = useQuery({
    queryKey: membersKey,
    queryFn: () => api('GET', `${base}/members?limit=100`, { schema: memberPageSchema }),
  });
  const invitations = useQuery({
    queryKey: invitationsKey,
    queryFn: () => api('GET', `${base}/invitations?limit=100`, { schema: invitationPageSchema }),
    enabled: may('member:write'),
  });
  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: OrgRole }) =>
      api('PATCH', `${base}/members/${userId}`, { body: { role } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: membersKey }),
  });
  const remove = useMutation({
    mutationFn: (member: Member) => api('DELETE', `${base}/members/${member.userId}`),
    onSuccess: async (_result, member) => {
      setRemoving(null);
      if (member.userId === me.data?.id) {
        await queryClient.invalidateQueries(organizationsQuery);
        router.replace('/o');
      } else {
        await queryClient.invalidateQueries({ queryKey: membersKey });
      }
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api('DELETE', `${base}/invitations/${id}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: invitationsKey }),
  });

  const manageable = manageableRoles(organization.role);
  const grantable = grantableRoles(organization.role);
  const leaving = removing?.userId === me.data?.id;
  const closeDialog = () => {
    setRemoving(null);
    remove.reset();
  };

  return (
    <>
      <PageHeader title="Team" />
      <Section title="Members">
        {members.isPending && <Loading />}
        <ErrorNotice error={members.error ?? changeRole.error} />
        <ul className="divide-y divide-line border-y border-line">
          {members.data?.data.map((member) => {
            const self = member.userId === me.data?.id;
            const mayManage = !self && manageable.includes(member.role);
            return (
              <li key={member.userId} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate text-sm font-medium">
                    {member.name}
                    {self && <span className="text-muted"> (you)</span>}
                  </p>
                  <p className="truncate text-sm text-muted">{member.email}</p>
                </div>
                {mayManage ? (
                  <select
                    aria-label={`Role of ${member.name}`}
                    className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm"
                    value={member.role}
                    disabled={changeRole.isPending}
                    onChange={(event) =>
                      changeRole.mutate({
                        userId: member.userId,
                        role: event.target.value as OrgRole,
                      })
                    }
                  >
                    {grantable.map((role) => (
                      <option key={role} value={role}>
                        {ROLE_LABEL[role]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm text-muted">{ROLE_LABEL[member.role]}</span>
                )}
                {(mayManage || (self && member.role !== 'OWNER')) && (
                  <Button kind="secondary" onClick={() => setRemoving(member)}>
                    {self ? 'Leave' : 'Remove'}
                    {!self && <span className="sr-only"> {member.name}</span>}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </Section>

      {may('member:write') && (
        <>
          <Section title="Invite someone" description="They get a link that works for 7 days.">
            <Form
              schema={createInvitationSchema}
              defaultValues={{ email: '', role: 'DEVELOPER' }}
              submitLabel="Send invitation"
              resetAfter
              onSubmit={async (body) => {
                await api('POST', `${base}/invitations`, { body, schema: invitationSchema });
                await queryClient.invalidateQueries({ queryKey: invitationsKey });
              }}
            >
              {({ register, formState: { errors } }) => (
                <>
                  <TextField
                    label="Email"
                    type="email"
                    autoComplete="off"
                    error={errors.email?.message}
                    {...register('email')}
                  />
                  <SelectField
                    label="Role"
                    hint="Viewers can look. Developers can also manage alerts, scans and non-production keys. Admins manage everything except ownership."
                    error={errors.role?.message}
                    {...register('role')}
                  >
                    {grantable.map((role) => (
                      <option key={role} value={role}>
                        {ROLE_LABEL[role]}
                      </option>
                    ))}
                  </SelectField>
                </>
              )}
            </Form>
          </Section>
          <Section title="Pending invitations">
            <ErrorNotice error={invitations.error ?? revoke.error} />
            {invitations.data?.data.length === 0 && <p className="text-sm text-muted">None.</p>}
            <ul className="divide-y divide-line">
              {invitations.data?.data.map((invitation) => (
                <li key={invitation.id} className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{invitation.email}</p>
                    <p className="text-sm text-muted">
                      {ROLE_LABEL[invitation.role]} · Until {formatDate(invitation.expiresAt)}
                    </p>
                  </div>
                  <Button
                    kind="secondary"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(invitation.id)}
                  >
                    Cancel<span className="sr-only"> invitation for {invitation.email}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}

      <Dialog
        open={removing !== null}
        title={leaving ? `Leave ${organization.name}?` : `Remove ${removing?.name ?? ''}?`}
        onClose={closeDialog}
      >
        <div className="space-y-5">
          <p className="text-sm text-muted">
            {leaving ? 'You lose' : 'They lose'} access at once. A new invitation is needed to come
            back.
          </p>
          <ErrorNotice error={remove.error} />
          <div className="flex gap-3">
            <Button
              kind="danger"
              pending={remove.isPending}
              onClick={() => removing && remove.mutate(removing)}
            >
              {leaving ? 'Leave' : 'Remove'}
            </Button>
            <Button kind="secondary" onClick={closeDialog}>
              Cancel
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
