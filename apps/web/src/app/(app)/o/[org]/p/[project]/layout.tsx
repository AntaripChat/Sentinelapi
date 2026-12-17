import type { ReactNode } from 'react';
import { ProjectBoundary } from '@/components/organization-context';

export default function ProjectLayout({ children }: { children: ReactNode }) {
  return <ProjectBoundary>{children}</ProjectBoundary>;
}
