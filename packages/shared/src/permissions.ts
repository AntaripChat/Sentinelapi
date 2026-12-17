import { z } from 'zod';

export const ORG_ROLES = ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'] as const;
export const orgRoleSchema = z.enum(ORG_ROLES);
export type OrgRole = z.infer<typeof orgRoleSchema>;

const VIEWER = ['project:read'] as const;
const DEVELOPER = [
  ...VIEWER,
  'alert:ack',
  'finding:update',
  'scan:run',
  'ai:use',
  'report:create',
  'alert_rule:write',
  'api_key:write',
] as const;
const ADMIN = [
  ...DEVELOPER,
  'api_key:write_production',
  'project:write',
  'channel:write',
  'member:write',
  'org:read_admin',
  'org:write',
] as const;
const OWNER = [...ADMIN, 'org:delete'] as const;

export type Permission = (typeof OWNER)[number];
export const PERMISSIONS: readonly Permission[] = OWNER;

const GRANTS: Record<OrgRole, readonly Permission[]> = { VIEWER, DEVELOPER, ADMIN, OWNER };

/** The single source of truth for access. The UI uses it to hide buttons; the API enforces it. */
export function can(role: OrgRole, permission: Permission): boolean {
  return GRANTS[role].includes(permission);
}

/** Roles someone may give to others: never above their own. Ownership moves only by transfer. */
export function grantableRoles(role: OrgRole): OrgRole[] {
  return can(role, 'member:write') ? ['ADMIN', 'DEVELOPER', 'VIEWER'] : [];
}

/** Roles of the people someone may change or remove. Admins cannot touch other admins. */
export function manageableRoles(role: OrgRole): OrgRole[] {
  if (role === 'OWNER') return ['ADMIN', 'DEVELOPER', 'VIEWER'];
  if (role === 'ADMIN') return ['DEVELOPER', 'VIEWER'];
  return [];
}
