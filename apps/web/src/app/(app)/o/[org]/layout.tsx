import type { ReactNode } from 'react';
import { OrganizationBoundary } from '@/components/organization-context';

export default function OrganizationLayout({ children }: { children: ReactNode }) {
  return <OrganizationBoundary>{children}</OrganizationBoundary>;
}
