'use client';

import { messageSchema, registerSchema } from '@sentinelapi/shared';
import Link from 'next/link';
import { useState } from 'react';
import { Form } from '@/components/form';
import { TextField } from '@/components/ui';
import { api } from '@/lib/api';

export default function RegisterPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  if (sentTo) {
    return (
      <div role="status">
        <h1 className="text-2xl font-semibold">Check your email</h1>
        <p className="mt-3 text-muted">
          We sent a message to {sentTo}. Open the link in it to finish creating your account.
        </p>
      </div>
    );
  }
  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold">Create your account</h1>
      <Form
        schema={registerSchema}
        defaultValues={{ name: '', email: '', password: '' }}
        submitLabel="Create account"
        onSubmit={async (values) => {
          await api('POST', '/auth/register', { body: values, schema: messageSchema });
          setSentTo(values.email);
        }}
      >
        {({ register, formState: { errors } }) => (
          <>
            <TextField
              label="Name"
              autoComplete="name"
              error={errors.name?.message}
              {...register('name')}
            />
            <TextField
              label="Email"
              type="email"
              autoComplete="email"
              error={errors.email?.message}
              {...register('email')}
            />
            <TextField
              label="Password"
              type="password"
              autoComplete="new-password"
              hint="At least 12 characters. A few random words work well."
              error={errors.password?.message}
              {...register('password')}
            />
          </>
        )}
      </Form>
      <p className="mt-6 text-sm text-muted">
        Already have an account?{' '}
        <Link href="/login" className="text-accent underline">
          Sign in
        </Link>
      </p>
    </>
  );
}
