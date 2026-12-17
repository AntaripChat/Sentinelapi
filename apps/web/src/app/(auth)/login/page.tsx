'use client';

import { loginResponseSchema, loginSchema, messageSchema } from '@sentinelapi/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Form } from '@/components/form';
import { Button, Notice, TextField } from '@/components/ui';
import { api, ApiError, session } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter();
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold">Sign in</h1>
      {unconfirmed && (
        <div className="mb-6 space-y-3">
          <Notice>Confirm your email address first. Use the link we sent you.</Notice>
          {sent ? (
            <p role="status" className="text-sm text-muted">
              We sent a new link to {unconfirmed}.
            </p>
          ) : (
            <Button
              kind="secondary"
              onClick={() =>
                void api('POST', '/auth/resend-verification', {
                  body: { email: unconfirmed },
                  schema: messageSchema,
                }).then(() => setSent(true))
              }
            >
              Send a new link
            </Button>
          )}
        </div>
      )}
      <Form
        schema={loginSchema}
        defaultValues={{ email: '', password: '' }}
        submitLabel="Sign in"
        onSubmit={async (body) => {
          try {
            const result = await api('POST', '/auth/login', { body, schema: loginResponseSchema });
            session.start(result.accessToken);
            router.replace('/o');
          } catch (error) {
            if (error instanceof ApiError && error.code === 'EMAIL_NOT_VERIFIED') {
              setUnconfirmed(body.email);
              return;
            }
            throw error;
          }
        }}
      >
        {({ register, formState: { errors } }) => (
          <>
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
              autoComplete="current-password"
              error={errors.password?.message}
              {...register('password')}
            />
          </>
        )}
      </Form>
      <div className="mt-6 flex justify-between text-sm">
        <Link href="/register" className="text-accent underline">
          Create account
        </Link>
        <Link href="/forgot-password" className="text-accent underline">
          Forgot password
        </Link>
      </div>
    </>
  );
}
