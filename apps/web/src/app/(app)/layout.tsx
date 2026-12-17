'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { ErrorNotice, Loading } from '@/components/ui';
import { refreshSession } from '@/lib/api';
import { useSession } from '@/lib/hooks';

/** Everything inside needs sign-in. The server checks every request again. */
export default function SignedInLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const session = useSession();
  const [failure, setFailure] = useState<unknown>(null);

  useEffect(() => {
    if (session === 'unknown') refreshSession().catch(setFailure);
    if (session === 'signedOut') {
      // The next person at this browser must not see cached data.
      queryClient.clear();
      router.replace('/login');
    }
  }, [session, router, queryClient]);

  if (failure) {
    return (
      <div className="mx-auto max-w-md p-8">
        <ErrorNotice error={failure} />
      </div>
    );
  }
  return session === 'signedIn' ? (
    children
  ) : (
    <div className="p-8">
      <Loading />
    </div>
  );
}
