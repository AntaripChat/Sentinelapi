import type {
  Prisma,
  PrismaClient,
  RequestMeta,
  TenantContext,
  TenantTransaction,
} from '@sentinelapi/database';

export interface AuditEvent {
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Prisma.InputJsonObject;
}

/** Saved in the same transaction as the change, so there is never one without the other. */
export async function recordAudit(
  tx: TenantTransaction,
  context: TenantContext,
  event: AuditEvent,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      organizationId: context.organizationId,
      actorUserId: context.userId,
      ...context.meta,
      ...event,
    },
  });
}

/** For events that belong to a person and not to an organization, such as a failed login. */
export async function recordAccountEvent(
  db: PrismaClient | TenantTransaction,
  userId: string | null,
  meta: RequestMeta,
  event: AuditEvent,
): Promise<void> {
  // createMany does not read the row back, which the app role may not do here.
  await db.auditLog.createMany({ data: [{ actorUserId: userId, ...meta, ...event }] });
}
