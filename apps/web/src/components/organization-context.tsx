'use client';

import { can, type Organization, type Permission, type Project } from '@sentinelapi/shared';
import { useQuery } from '@tanstack/react-query';
import { createContext, use, type ReactNode } from 'react';
import { organizationsQuery, projectsQuery, useOrganization, useProject } from '@/lib/hooks';
import { AppShell } from './app-shell';
import { EmptyState, ErrorNotice, Loading } from './ui';

const OrganizationContext = createContext<Organization | null>(null);
const ProjectContext = createContext<Project | null>(null);

/** The organization of the current page, and what the user may do there. */
export function useCurrentOrganization() {
  const organization = use(OrganizationContext);
  if (!organization) throw new Error('Used outside an organization page');
  return { organization, may: (permission: Permission) => can(organization.role, permission) };
}

export function useCurrentProject(): Project {
  const project = use(ProjectContext);
  if (!project) throw new Error('Used outside a project page');
  return project;
}

export function OrganizationBoundary({ children }: { children: ReactNode }) {
  const { error, isPending } = useQuery(organizationsQuery);
  const organization = useOrganization();
  if (!organization) {
    return (
      <AppShell>
        {isPending ? <Loading /> : <ErrorNotice error={error} />}
        {!isPending && !error && (
          <EmptyState title="Organization not found">
            It may have been deleted or renamed, or you are not a member.
          </EmptyState>
        )}
      </AppShell>
    );
  }
  return (
    <AppShell organization={organization}>
      <OrganizationContext value={organization}>{children}</OrganizationContext>
    </AppShell>
  );
}

export function ProjectBoundary({ children }: { children: ReactNode }) {
  const { organization } = useCurrentOrganization();
  const { error, isPending } = useQuery(projectsQuery(organization.id));
  const project = useProject(organization);
  if (project) return <ProjectContext value={project}>{children}</ProjectContext>;
  if (isPending) return <Loading />;
  if (error) return <ErrorNotice error={error} />;
  return <EmptyState title="Project not found">It may have been deleted or renamed.</EmptyState>;
}
