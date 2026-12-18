'use client';

import type { Organization } from '@sentinelapi/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api, session } from '@/lib/api';
import { notificationsQuery, organizationsQuery, projectsQuery } from '@/lib/hooks';
import { ThemeToggle } from './theme-toggle';
import { Button } from './ui';

const SELECT = 'w-full rounded-md border border-line bg-surface px-2 py-1.5 text-sm';

/** `keepFilters` carries the chosen environment and period over to the next page. */
function NavLink({
  href,
  keepFilters = false,
  children,
}: {
  href: string;
  keepFilters?: boolean;
  children: ReactNode;
}) {
  const current = usePathname() === href;
  const filters = useSearchParams().toString();
  return (
    <Link
      href={keepFilters && filters ? `${href}?${filters}` : href}
      aria-current={current ? 'page' : undefined}
      className={`block rounded-md px-3 py-1.5 text-sm hover:bg-surface ${current ? 'bg-surface font-medium' : 'text-muted'}`}
    >
      {children}
    </Link>
  );
}

function UnreadCount({ organization }: { organization: Organization }) {
  const unread = useQuery(notificationsQuery(organization.id)).data?.unread ?? 0;
  if (unread === 0) return null;
  return (
    <span className="ml-2 rounded-full bg-accent px-1.5 py-0.5 text-xs text-on-accent">
      {unread}
      <span className="sr-only"> unread</span>
    </span>
  );
}

function Navigation({ organization }: { organization: Organization | undefined }) {
  const router = useRouter();
  const { project: projectSlug } = useParams<{ project?: string }>();
  const organizations = useQuery(organizationsQuery).data?.data ?? [];
  const projects = useQuery({
    ...projectsQuery(organization?.id ?? ''),
    enabled: Boolean(organization),
  }).data?.data;
  const base = organization && `/o/${organization.slug}`;

  return (
    <nav aria-label="Main" className="space-y-6">
      {organization && (
        <div>
          <label htmlFor="organization" className="mb-1 block text-xs text-muted">
            Organization
          </label>
          <select
            id="organization"
            className={SELECT}
            value={organization.slug}
            onChange={(event) =>
              router.push(event.target.value ? `/o/${event.target.value}` : '/o')
            }
          >
            {organizations.map((o) => (
              <option key={o.id} value={o.slug}>
                {o.name}
              </option>
            ))}
            <option value="">All organizations…</option>
          </select>
          <div className="mt-2 space-y-0.5">
            <NavLink href={base ?? '/o'}>Projects</NavLink>
            <NavLink href={`${base}/notifications`}>
              Notifications
              <UnreadCount organization={organization} />
            </NavLink>
            <NavLink href={`${base}/team`}>Team</NavLink>
            <NavLink href={`${base}/settings`}>Settings</NavLink>
          </div>
        </div>
      )}
      {base && projectSlug && projects && (
        <div>
          <label htmlFor="project" className="mb-1 block text-xs text-muted">
            Project
          </label>
          <select
            id="project"
            className={SELECT}
            value={projectSlug}
            onChange={(event) => router.push(`${base}/p/${event.target.value}`)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.slug}>
                {p.name}
              </option>
            ))}
          </select>
          <div className="mt-2 space-y-0.5">
            <NavLink href={`${base}/p/${projectSlug}`} keepFilters>
              Overview
            </NavLink>
            <NavLink href={`${base}/p/${projectSlug}/monitoring`} keepFilters>
              Monitoring
            </NavLink>
            <NavLink href={`${base}/p/${projectSlug}/endpoints`} keepFilters>
              Endpoints
            </NavLink>
            <NavLink href={`${base}/p/${projectSlug}/security`} keepFilters>
              Security
            </NavLink>
            <NavLink href={`${base}/p/${projectSlug}/alerts`}>Alerts</NavLink>
            <NavLink href={`${base}/p/${projectSlug}/api-keys`}>API keys</NavLink>
            <NavLink href={`${base}/p/${projectSlug}/settings`}>Project settings</NavLink>
          </div>
        </div>
      )}
      <div className="space-y-0.5 border-t border-line pt-4">
        <NavLink href="/o">Organizations</NavLink>
        <NavLink href="/profile">Profile</NavLink>
      </div>
      <div className="flex flex-wrap gap-2">
        <ThemeToggle />
        <Button
          kind="secondary"
          className="py-1.5"
          onClick={() => void api('POST', '/auth/logout').finally(() => session.end())}
        >
          Sign out
        </Button>
      </div>
    </nav>
  );
}

export function AppShell({
  organization,
  children,
}: {
  organization?: Organization;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="md:grid md:min-h-dvh md:grid-cols-[15rem_1fr]">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-surface focus:p-3"
      >
        Skip to content
      </a>
      <header className="border-b border-line p-4 md:border-r md:border-b-0">
        <div className="flex items-center justify-between md:mb-6">
          <Link href="/o" className="font-semibold">
            SentinelAPI
          </Link>
          <Button
            kind="secondary"
            className="md:hidden"
            aria-expanded={menuOpen}
            aria-controls="menu"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            Menu
          </Button>
        </div>
        <div id="menu" className={`${menuOpen ? 'mt-4' : 'hidden'} md:mt-0 md:block`}>
          <Navigation organization={organization} />
        </div>
      </header>
      <main id="content" className="min-w-0 px-5 py-8 sm:px-10">
        <div className="mx-auto max-w-5xl">{children}</div>
      </main>
    </div>
  );
}
