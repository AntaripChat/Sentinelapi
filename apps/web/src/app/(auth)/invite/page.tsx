'use client';

import { organizationSchema } from '@sentinelapi/shared';
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Button, buttonClass, ErrorNotice, Loading, Notice } from '@/components/ui';
import { api, refreshSession } from '@/lib/api';
import { useLinkToken, useSession } from '@/lib/hooks';

export default function InvitePage() {
  const router = useRouter();
  const token = useLinkToken();
  const session = useSession();
  const accept = useMutation({
    mutationFn: () =>
      api('POST', '/invitations/accept', { body: { token }, schema: organizationSchema }),
    onSuccess: (organization) => router.replace(`/o/${organization.slug}`),
  });

  useEffect(() => {
    if (session === 'unknown') refreshSession().catch(() => undefined);
  }, [session]);

  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold">Join an organization</h1>
      {!token && (
        <Notice kind="error">This link is incomplete. Open it again from the email.</Notice>
      )}
      {token && session === 'unknown' && <Loading />}
      {token && session === 'signedOut' && (
        <div className="space-y-5">
          <p className="text-muted">
            Sign in or create an account with the address that received the invitation. Then open
            the link in the email again.
          </p>
          <div className="flex gap-3">
            <Link href="/login" className={buttonClass()}>
              Sign in
            </Link>
            <Link href="/register" className={buttonClass('secondary')}>
              Create account
            </Link>
          </div>
        </div>
      )}
      {token && session === 'signedIn' && (
        <div className="space-y-5">
          <ErrorNotice error={accept.error} />
          <Button pending={accept.isPending} onClick={() => accept.mutate()}>
            Accept invitation
          </Button>
        </div>
      )}
    </>
  );
}
