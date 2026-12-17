import { z } from 'zod';
import {
  emailSchema,
  idSchema,
  pageOf,
  pageQuerySchema,
  slugSchema,
  timestampSchema,
} from './common.js';
import { orgRoleSchema } from './permissions.js';

const organizationNameSchema = z.string().trim().min(2, 'Use at least 2 characters').max(120);

export const organizationSchema = z.object({
  id: idSchema,
  name: z.string(),
  slug: z.string(),
  role: orgRoleSchema,
  createdAt: timestampSchema,
});
export type Organization = z.infer<typeof organizationSchema>;
export const organizationListSchema = z.object({ data: z.array(organizationSchema) });

export const createOrganizationSchema = z.strictObject({ name: organizationNameSchema });
export const updateOrganizationSchema = z.strictObject({
  name: organizationNameSchema.optional(),
  slug: slugSchema.optional(),
});
export const deleteOrganizationSchema = z.strictObject({ confirmName: z.string().max(120) });
export const transferOwnershipSchema = z.strictObject({
  userId: idSchema,
  password: z.string().min(1).max(128),
});

export const memberSchema = z.object({
  userId: idSchema,
  name: z.string(),
  email: z.string(),
  role: orgRoleSchema,
  joinedAt: timestampSchema,
});
export type Member = z.infer<typeof memberSchema>;
export const memberPageSchema = pageOf(memberSchema);

const assignableRoleSchema = orgRoleSchema.exclude(['OWNER']);
export const updateMemberSchema = z.strictObject({ role: assignableRoleSchema });
export const createInvitationSchema = z.strictObject({
  email: emailSchema,
  role: assignableRoleSchema,
});
export const acceptInvitationSchema = z.strictObject({ token: z.string().min(20).max(200) });

export const invitationSchema = z.object({
  id: idSchema,
  email: z.string(),
  role: orgRoleSchema,
  expiresAt: timestampSchema,
  createdAt: timestampSchema,
});
export type Invitation = z.infer<typeof invitationSchema>;
export const invitationPageSchema = pageOf(invitationSchema);

export const auditLogQuerySchema = pageQuerySchema.extend({
  action: z.string().max(80).optional(),
  actorUserId: idSchema.optional(),
});
export const auditLogSchema = z.object({
  id: idSchema,
  action: z.string(),
  actorUserId: idSchema.nullable(),
  targetType: z.string().nullable(),
  targetId: idSchema.nullable(),
  metadata: z.unknown(),
  ipMasked: z.string().nullable(),
  createdAt: timestampSchema,
});
export type AuditLogEntry = z.infer<typeof auditLogSchema>;
export const auditLogPageSchema = pageOf(auditLogSchema);
