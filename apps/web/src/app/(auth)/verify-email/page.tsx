'use client';

import { loginResponseSchema, verifyEmailSchema } from '@sentinelapi/shared';
import { useRouter } from 'next/navigation';
import { Form } from '@/components/form';
import { Notice, TextField } from '@/components/ui';
import { api, session } from '@/lib/api';
import { useLinkToken } from '@/lib/hooks';

const schema = verifyEmailSchema.pick({ password: true });

export default function VerifyEmailPage() {
  const router = useRouter();
  const token = useLinkToken();
  return (
    <>
      <h1 className="text-2xl font-semibold">Confirm your email</h1>
      <p className="mt-2 mb-6 text-muted">Enter the password you chose when you signed up.</p>
      {token ? (
        <Form
          schema={schema}
          defaultValues={{ password: '' }}
          submitLabel="Confirm and sign in"
          onSubmit={async ({ password }) => {
            const body = { token, password };
            const result = await api('POST', '/auth/verify-email', {
              body,
              schema: loginResponseSchema,
            });
            session.start(result.accessToken);
            router.replace('/o');
          }}
        >
          {({ register, formState: { errors } }) => (
            <TextField
              label="Password"
              type="password"
              autoComplete="current-password"
              error={errors.password?.message}
              {...register('password')}
            />
          )}
        </Form>
      ) : (
        <Notice kind="error">This link is incomplete. Open it again from the email.</Notice>
      )}
    </>
  );
}
