import { randomUUID } from 'node:crypto';
import type { OrgRole, PrismaClient } from './generated/client.js';
import type { Prisma } from './generated/client.js';
import { applyTenant } from './tenant-filter.js';

export interface RequestMeta {
  requestId: string;
  ipMasked: string | null;
}

export interface Membership {
  organizationId: string;
  userId: string;
  role: OrgRole;
}

/** The organization that queries are limited to. */
export class TenantScope {
  readonly organizationId: string;

  protected constructor(organizationId: string) {
    this.organizationId = organizationId;
  }

  /** For background jobs and ingestion, where the organization comes from our own database. */
  static forJob(organizationId: string): TenantScope {
    return new TenantScope(organizationId);
  }
}

/**
 * Proof that a user may act in an organization. Repositories require one, and it can only be
 * made from a membership that was read from the database, or for an organization about to exist.
 */
export class TenantContext extends TenantScope {
  readonly userId: string;
  readonly role: OrgRole;
  readonly meta: RequestMeta;

  private constructor(membership: Membership, meta: RequestMeta) {
    super(membership.organizationId);
    this.userId = membership.userId;
    this.role = membership.role;
    this.meta = meta;
  }

  static fromMembership(membership: Membership, meta: RequestMeta): TenantContext {
    return new TenantContext(membership, meta);
  }

  static forNewOrganization(userId: string, meta: RequestMeta): TenantContext {
    return new TenantContext({ organizationId: randomUUID(), userId, role: 'OWNER' }, meta);
  }
}

export type TenantTransaction = Prisma.TransactionClient;

/**
 * Runs `work` in one transaction limited to the organization, twice over: every query gets a
 * filter here, and PostgreSQL applies row-level security on its own.
 * Keep it short: no password hashing, email or network calls inside.
 */
export function withTenant<T>(
  client: PrismaClient,
  scope: TenantScope,
  work: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  const { organizationId } = scope;
  const filtered = client.$extends({
    query: {
      $allModels: {
        $allOperations: ({ model, operation, args, query }) =>
          query(applyTenant(model, operation, args, organizationId) as typeof args),
      },
    },
  });
  return filtered.$transaction(async (tx) => {
    // `true` limits the setting to this transaction, so a pooled connection cannot carry it over.
    await tx.$executeRaw`SELECT set_config('app.org_id', ${organizationId}, true)`;
    // The extension changes values only, so the plain transaction type still describes it.
    return work(tx as unknown as TenantTransaction);
  });
}
