'use client';

import {
  changePasswordSchema,
  confirmPasswordSchema,
  sessionListSchema,
  updateProfileSchema,
  userSchema,
} from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { Form } from '@/components/form';
import {
  Button,
  ErrorNotice,
  formatDate,
  Loading,
  Notice,
  PageHeader,
  Section,
  TextField,
} from '@/components/ui';
import { api, session } from '@/lib/api';

export default function ProfilePage() {
  const queryClient = useQueryClient();
  const [passwordChanged, setPasswordChanged] = useState(false);
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api('GET', '/me', { schema: userSchema }),
  });
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api('GET', '/me/sessions', { schema: sessionListSchema }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api('DELETE', `/me/sessions/${id}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['sessions'] }),
  });

  return (
    <AppShell>
      <PageHeader title="Profile" />
      {me.isPending && <Loading />}
      <ErrorNotice error={me.error} />
      {me.data && (
        <Section title="About you" description={me.data.email}>
          <Form
            key={me.data.name}
            schema={updateProfileSchema}
            defaultValues={{ name: me.data.name }}
            submitLabel="Save"
            onSubmit={async (body) => {
              await api('PATCH', '/me', { body, schema: userSchema });
              await queryClient.invalidateQueries({ queryKey: ['me'] });
            }}
          >
            {({ register, formState: { errors } }) => (
              <TextField
                label="Name"
                autoComplete="name"
                error={errors.name?.message}
                {...register('name')}
              />
            )}
          </Form>
        </Section>
      )}
      <Section title="Password" description="Changing it signs out your other devices.">
        {passwordChanged && (
          <div className="mb-5">
            <Notice>Password changed.</Notice>
          </div>
        )}
        <Form
          schema={changePasswordSchema}
          defaultValues={{ currentPassword: '', newPassword: '' }}
          submitLabel="Change password"
          resetAfter
          onSubmit={async (body) => {
            setPasswordChanged(false);
            await api('POST', '/me/change-password', { body });
            setPasswordChanged(true);
            await queryClient.invalidateQueries({ queryKey: ['sessions'] });
          }}
        >
          {({ register, formState: { errors } }) => (
            <>
              <TextField
                label="Current password"
                type="password"
                autoComplete="current-password"
                error={errors.currentPassword?.message}
                {...register('currentPassword')}
              />
              <TextField
                label="New password"
                type="password"
                autoComplete="new-password"
                hint="At least 12 characters."
                error={errors.newPassword?.message}
                {...register('newPassword')}
              />
            </>
          )}
        </Form>
      </Section>
      <Section title="Signed-in devices">
        {sessions.isPending && <Loading />}
        <ErrorNotice error={sessions.error ?? revoke.error} />
        <ul className="divide-y divide-line border-y border-line">
          {sessions.data?.data.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-4 py-3 text-sm">
              <div className="min-w-0">
                <p className="truncate">{item.userAgent ?? 'Unknown device'}</p>
                <p className="text-muted">
                  {item.ipMasked} · Last used {formatDate(item.lastUsedAt)}
                </p>
              </div>
              {item.current ? (
                <span className="shrink-0 text-muted">This device</span>
              ) : (
                <Button
                  kind="secondary"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(item.id)}
                >
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Section>
      <Section
        title="Delete account"
        description="Transfer or delete the organizations you own first. This cannot be undone."
      >
        <Form
          schema={confirmPasswordSchema}
          defaultValues={{ password: '' }}
          submitLabel="Delete my account"
          danger
          onSubmit={async (body) => {
            await api('DELETE', '/me', { body });
            session.end();
          }}
        >
          {({ register, formState: { errors } }) => (
            <TextField
              label="Your password"
              type="password"
              autoComplete="current-password"
              error={errors.password?.message}
              {...register('password')}
            />
          )}
        </Form>
      </Section>
    </AppShell>
  );
}
