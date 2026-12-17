'use client';

import { emailOnlySchema, messageSchema } from '@sentinelapi/shared';
import { useState } from 'react';
import { Form } from '@/components/form';
import { TextField } from '@/components/ui';
import { api } from '@/lib/api';

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  if (sent) {
    return (
      <div role="status">
        <h1 className="text-2xl font-semibold">Check your email</h1>
        <p className="mt-3 text-muted">
          If the address has an account, a link to choose a new password is on its way.
        </p>
      </div>
    );
  }
  return (
    <>
      <h1 className="text-2xl font-semibold">Forgot your password?</h1>
      <p className="mt-2 mb-6 text-muted">We will send you a link to choose a new one.</p>
      <Form
        schema={emailOnlySchema}
        defaultValues={{ email: '' }}
        submitLabel="Send link"
        onSubmit={async (body) => {
          await api('POST', '/auth/forgot-password', { body, schema: messageSchema });
          setSent(true);
        }}
      >
        {({ register, formState: { errors } }) => (
          <TextField
            label="Email"
            type="email"
            autoComplete="email"
            error={errors.email?.message}
            {...register('email')}
          />
        )}
      </Form>
    </>
  );
}
