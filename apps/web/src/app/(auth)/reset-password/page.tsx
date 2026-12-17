'use client';

import { resetPasswordSchema } from '@sentinelapi/shared';
import Link from 'next/link';
import { useState } from 'react';
import { Form } from '@/components/form';
import { buttonClass, Notice, TextField } from '@/components/ui';
import { api } from '@/lib/api';
import { useLinkToken } from '@/lib/hooks';

const schema = resetPasswordSchema.pick({ password: true });

export default function ResetPasswordPage() {
  const token = useLinkToken();
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <div role="status">
        <h1 className="text-2xl font-semibold">Password changed</h1>
        <p className="mt-3 mb-6 text-muted">All devices were signed out.</p>
        <Link href="/login" className={buttonClass()}>
          Sign in
        </Link>
      </div>
    );
  }
  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold">Choose a new password</h1>
      {token ? (
        <Form
          schema={schema}
          defaultValues={{ password: '' }}
          submitLabel="Change password"
          onSubmit={async ({ password }) => {
            await api('POST', '/auth/reset-password', { body: { token, password } });
            setDone(true);
          }}
        >
          {({ register, formState: { errors } }) => (
            <TextField
              label="New password"
              type="password"
              autoComplete="new-password"
              hint="At least 12 characters."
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
