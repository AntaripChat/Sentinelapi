import {
  grantableRoles,
  manageableRoles,
  type auditLogQuerySchema,
  type OrgRole,
  type PageQuery,
  type updateOrganizationSchema,
} from '@sentinelapi/shared';
import {
  TenantContext,
  withTenant,
  type PrismaClient,
  type RequestMeta,
  type TenantTransaction,
} from '@sentinelapi/database';
import type { PendingInvitation } from '@sentinelapi/database/system';
import type { z } from 'zod';
import { AppError, notFound } from '../../platform/errors.js';
import { cursorFilter, toPage } from '../../platform/pagination.js';
import { isUniqueViolation, withFreeSlug } from '../../platform/slug.js';
import { createToken, hashToken } from '../../platform/tokens.js';
import { recordAudit } from '../audit/index.js';
import type { EmailSender } from '../email/index.js';

const DAY_MS = 86_400_000;
const INVITATION_DAYS = 7;
const FREE_PLAN = { plan: 'FREE', monthlyEventLimit: 1_000_000 } as const;

interface Dependencies {
  db: PrismaClient;
  findPendingInvitation: (
    tokenHash: Uint8Array<ArrayBuffer>,
    now: Date,
  ) => Promise<PendingInvitation | null>;
  confirmPassword: (userId: string, password: string) => Promise<{ id: string }>;
  /** Finds the organization's API keys; calling the result removes them from the cache. */
  forgetKeys: (tx: TenantTransaction) => Promise<() => Promise<void>>;
  email: EmailSender;
  appUrl: string;
  now: () => Date;
}

const forbidden = (message: string) => new AppError(403, 'FORBIDDEN', message);
const conflict = (message: string) => new AppError(409, 'CONFLICT', message);

export type OrganizationsService = ReturnType<typeof createOrganizationsService>;

export function createOrganizationsService({
  db,
  findPendingInvitation,
  confirmPassword,
  forgetKeys,
  email,
  appUrl,
  now,
}: Dependencies) {
  const getOrganization = (context: TenantContext) =>
    withTenant(db, context, async (tx) => {
      const row = await tx.organization.findFirst({
        where: { id: context.organizationId, deletedAt: null },
      });
      if (!row) throw notFound();
      return { ...row, role: context.role };
    });

  return {
    get: getOrganization,

    async create(userId: string, name: string, meta: RequestMeta) {
      return withFreeSlug(name, (slug) => {
        const context = TenantContext.forNewOrganization(userId, meta);
        const start = now();
        const end = new Date(start);
        end.setUTCMonth(end.getUTCMonth() + 1);
        return withTenant(db, context, async (tx) => {
          const organization = await tx.organization.create({
            data: { id: context.organizationId, name, slug },
          });
          const { organizationId } = context;
          await tx.organizationMember.create({ data: { organizationId, userId, role: 'OWNER' } });
          await tx.subscription.create({
            data: {
              organizationId,
              ...FREE_PLAN,
              currentPeriodStart: start,
              currentPeriodEnd: end,
            },
          });
          await recordAudit(tx, context, { action: 'organization.created', metadata: { name } });
          return { ...organization, role: context.role };
        });
      });
    },

    async update(context: TenantContext, input: z.infer<typeof updateOrganizationSchema>) {
      try {
        await withTenant(db, context, async (tx) => {
          await tx.organization.update({ where: { id: context.organizationId }, data: input });
          await recordAudit(tx, context, { action: 'organization.updated', metadata: input });
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('This short name is already taken');
        throw error;
      }
      return getOrganization(context);
    },

    /** Access stops at once. The data is erased 30 days later. */
    async remove(context: TenantContext, confirmName: string): Promise<void> {
      const forget = await withTenant(db, context, async (tx) => {
        const { count } = await tx.organization.updateMany({
          where: { id: context.organizationId, name: confirmName, deletedAt: null },
          data: { deletedAt: now() },
        });
        if (count === 0) {
          throw new AppError(400, 'VALIDATION_FAILED', 'The name does not match');
        }
        await recordAudit(tx, context, { action: 'organization.deleted' });
        return forgetKeys(tx);
      });
      await forget();
    },

    async transferOwnership(
      context: TenantContext,
      targetUserId: string,
      password: string,
    ): Promise<void> {
      if (targetUserId === context.userId) throw conflict('You already own this organization');
      await confirmPassword(context.userId, password);
      const { organizationId, userId } = context;
      await withTenant(db, context, async (tx) => {
        // Demote first: the database allows only one owner at any moment.
        const demoted = await tx.organizationMember.updateMany({
          where: { organizationId, userId, role: 'OWNER' },
          data: { role: 'ADMIN' },
        });
        const promoted = await tx.organizationMember.updateMany({
          where: { organizationId, userId: targetUserId },
          data: { role: 'OWNER' },
        });
        if (demoted.count !== 1 || promoted.count !== 1) throw notFound();
        await recordAudit(tx, context, {
          action: 'organization.ownership_transferred',
          targetType: 'user',
          targetId: targetUserId,
        });
      });
    },

    listMembers(context: TenantContext, { limit, cursor }: PageQuery) {
      return withTenant(db, context, async (tx) => {
        const rows = await tx.organizationMember.findMany({
          where: cursorFilter(cursor),
          include: { user: { select: { name: true, email: true } } },
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        return toPage(rows, limit, (row) => ({
          userId: row.userId,
          name: row.user.name,
          email: row.user.email,
          role: row.role,
          joinedAt: row.createdAt.toISOString(),
        }));
      });
    },

    async changeRole(context: TenantContext, targetUserId: string, role: OrgRole): Promise<void> {
      if (targetUserId === context.userId) throw forbidden('You cannot change your own role');
      if (!grantableRoles(context.role).includes(role)) {
        throw forbidden('You cannot give this role');
      }
      await withTenant(db, context, async (tx) => {
        const target = await tx.organizationMember.findFirst({ where: { userId: targetUserId } });
        if (!target) throw notFound();
        // The role condition is checked again by the update, so a change in between cannot slip by.
        const { count } = await tx.organizationMember.updateMany({
          where: { id: target.id, role: { in: manageableRoles(context.role) } },
          data: { role },
        });
        if (count === 0) throw forbidden('You cannot change this person’s role');
        await recordAudit(tx, context, {
          action: 'member.role_changed',
          targetType: 'user',
          targetId: targetUserId,
          metadata: { from: target.role, to: role },
        });
      });
    },

    /** Removes someone, or lets a person leave. The owner has to transfer ownership first. */
    async removeMember(context: TenantContext, targetUserId: string): Promise<void> {
      const leaving = targetUserId === context.userId;
      if (leaving && context.role === 'OWNER') {
        throw conflict('Transfer ownership before leaving');
      }
      if (!leaving && manageableRoles(context.role).length === 0) {
        throw forbidden('Your role does not allow this');
      }
      await withTenant(db, context, async (tx) => {
        const target = await tx.organizationMember.findFirst({ where: { userId: targetUserId } });
        if (!target) throw notFound();
        const { count } = await tx.organizationMember.deleteMany({
          where: {
            id: target.id,
            role: leaving ? { not: 'OWNER' } : { in: manageableRoles(context.role) },
          },
        });
        if (count === 0) throw forbidden('You cannot remove this person');
        await recordAudit(tx, context, {
          action: leaving ? 'member.left' : 'member.removed',
          targetType: 'user',
          targetId: targetUserId,
        });
      });
    },

    listInvitations(context: TenantContext, { limit, cursor }: PageQuery) {
      return withTenant(db, context, async (tx) => {
        const rows = await tx.invitation.findMany({
          where: {
            ...cursorFilter(cursor),
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: now() },
          },
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        return toPage(rows, limit, presentInvitation);
      });
    },

    async invite(context: TenantContext, address: string, role: OrgRole) {
      if (!grantableRoles(context.role).includes(role)) {
        throw forbidden('You cannot give this role');
      }
      const { token, hash } = createToken();
      const at = now();
      const { invitation, organization } = await withTenant(db, context, async (tx) => {
        const member = await tx.organizationMember.findFirst({
          where: { user: { email: address } },
        });
        if (member) throw conflict('This person is already a member');
        // Inviting again replaces the earlier link.
        await tx.invitation.updateMany({
          where: { email: address, acceptedAt: null, revokedAt: null },
          data: { revokedAt: at },
        });
        const created = await tx.invitation.create({
          data: {
            organizationId: context.organizationId,
            email: address,
            role,
            tokenHash: hash,
            invitedById: context.userId,
            expiresAt: new Date(at.getTime() + INVITATION_DAYS * DAY_MS),
          },
        });
        await recordAudit(tx, context, {
          action: 'invitation.created',
          targetType: 'invitation',
          targetId: created.id,
          metadata: { role },
        });
        const found = await tx.organization.findUniqueOrThrow({
          where: { id: context.organizationId },
        });
        return { invitation: created, organization: found };
      });
      await email.send({
        to: address,
        // A name is chosen by a user, so line breaks are removed before it goes into a header.
        subject: `Join ${organization.name.replace(/\s+/g, ' ')} on SentinelAPI`,
        text: `You have been invited to join ${organization.name} on SentinelAPI as ${role.toLowerCase()}.

${new URL(`/invite#token=${token}`, appUrl).href}

Sign in or create an account with this email address to accept. The link works for ${INVITATION_DAYS} days.`,
      });
      return presentInvitation(invitation);
    },

    async revokeInvitation(context: TenantContext, invitationId: string): Promise<void> {
      await withTenant(db, context, async (tx) => {
        const { count } = await tx.invitation.updateMany({
          where: { id: invitationId, acceptedAt: null, revokedAt: null },
          data: { revokedAt: now() },
        });
        if (count === 0) throw notFound();
        await recordAudit(tx, context, {
          action: 'invitation.revoked',
          targetType: 'invitation',
          targetId: invitationId,
        });
      });
    },

    async acceptInvitation(userId: string, token: string, meta: RequestMeta) {
      const at = now();
      const invitation = await findPendingInvitation(hashToken(token), at);
      const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
      // One answer for every reason, so a forwarded link reveals nothing.
      const invalid = new AppError(
        404,
        'NOT_FOUND',
        'This invitation is not valid for the account you are signed in with',
      );
      if (!invitation || invitation.email !== user.email) throw invalid;
      // The person who invited may have lost the right to do so in the meantime.
      const { inviterRole, role, organizationId } = invitation;
      if (!inviterRole || !grantableRoles(inviterRole).includes(role)) throw invalid;

      const context = TenantContext.fromMembership({ organizationId, userId, role }, meta);
      try {
        await withTenant(db, context, async (tx) => {
          const { count } = await tx.invitation.updateMany({
            where: { id: invitation.id, acceptedAt: null, revokedAt: null },
            data: { acceptedAt: at },
          });
          if (count === 0) throw invalid;
          await tx.organizationMember.create({ data: { organizationId, userId, role } });
          await recordAudit(tx, context, {
            action: 'invitation.accepted',
            targetType: 'invitation',
            targetId: invitation.id,
          });
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('You are already a member');
        throw error;
      }
      return getOrganization(context);
    },

    listAuditLogs(context: TenantContext, query: z.infer<typeof auditLogQuerySchema>) {
      const { limit, cursor, action, actorUserId } = query;
      return withTenant(db, context, async (tx) => {
        const rows = await tx.auditLog.findMany({
          where: {
            ...cursorFilter(cursor),
            ...(action && { action }),
            ...(actorUserId && { actorUserId }),
          },
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        return toPage(rows, limit, (row) => ({
          id: row.id,
          action: row.action,
          actorUserId: row.actorUserId,
          targetType: row.targetType,
          targetId: row.targetId,
          metadata: row.metadata,
          ipMasked: row.ipMasked,
          createdAt: row.createdAt.toISOString(),
        }));
      });
    },
  };
}

function presentInvitation(row: {
  id: string;
  email: string;
  role: OrgRole;
  expiresAt: Date;
  createdAt: Date;
}) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}
