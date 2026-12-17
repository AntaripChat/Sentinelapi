import Link from 'next/link';
import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-sm flex-col px-5 py-8">
      <Link href="/" className="font-semibold">
        SentinelAPI
      </Link>
      <main className="my-auto py-12">{children}</main>
    </div>
  );
}
