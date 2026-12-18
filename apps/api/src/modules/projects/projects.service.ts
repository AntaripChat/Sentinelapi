import {
  can,
  ENVIRONMENT_TYPES,
  type createProjectSchema,
  type PageQuery,
  type updateEnvironmentSchema,
  type updateProjectSchema,
} from '@sentinelapi/shared';
import {
  withTenant,
  type APIKey,
  type Environment,
  type Prisma,
  type PrismaClient,
  type Project,
  type TenantContext,
  type TenantTransaction,
} from '@sentinelapi/database';
import type { z } from 'zod';
import { AppError, notFound } from '../../platform/errors.js';
import { cursorFilter, toPage } from '../../platform/pagination.js';
import { isUniqueViolation, withFreeSlug } from '../../platform/slug.js';
import { recordAudit } from '../audit/index.js';
import type { ApiKeyCache } from './api-key-cache.js';
import { createApiKey } from './api-key.js';

const withEnvironments = { environments: { orderBy: { type: 'asc' } } } as const;

export type ProjectsService = ReturnType<typeof createProjectsService>;

interface Dependencies {
  db: PrismaClient;
  now: () => Date;
  keyCache: ApiKeyCache;
  /** Adds what other modules want in every new project, in the same transaction. */
  onCreated: (tx: TenantTransaction, context: TenantContext, projectId: string) => Promise<void>;
}

export function createProjectsService({ db, now, keyCache, onCreated }: Dependencies) {
  /** Row-level security hides other tenants, so "not yours" and "not there" look the same. */
  async function findProject(tx: TenantTransaction, id: string) {
    const project = await tx.project.findFirst({
      where: { id, deletedAt: null },
      include: withEnvironments,
    });
    if (!project) throw notFound();
    return project;
  }

  async function findEnvironment(tx: TenantTransaction, id: string) {
    const environment = await tx.environment.findFirst({
      where: { id, project: { deletedAt: null } },
    });
    if (!environment) throw notFound();
    return environment;
  }

  return {
    list(context: TenantContext, { limit, cursor }: PageQuery) {
      return withTenant(db, context, async (tx) => {
        const rows = await tx.project.findMany({
          where: { ...cursorFilter(cursor), deletedAt: null },
          include: withEnvironments,
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        return toPage(rows, limit, presentProject);
      });
    },

    create(context: TenantContext, input: z.infer<typeof createProjectSchema>) {
      const { organizationId } = context;
      return withFreeSlug(input.name, (slug) =>
        withTenant(db, context, async (tx) => {
          const project = await tx.project.create({ data: { ...input, slug, organizationId } });
          await tx.environment.createMany({
            data: ENVIRONMENT_TYPES.map((type) => ({
              type,
              organizationId,
              projectId: project.id,
            })),
          });
          await onCreated(tx, context, project.id);
          await recordAudit(tx, context, {
            action: 'project.created',
            targetType: 'project',
            targetId: project.id,
            metadata: { name: input.name },
          });
          return presentProject(await findProject(tx, project.id));
        }),
      );
    },

    get: (context: TenantContext, id: string) =>
      withTenant(db, context, async (tx) => presentProject(await findProject(tx, id))),

    async update(context: TenantContext, id: string, input: z.infer<typeof updateProjectSchema>) {
      try {
        return await withTenant(db, context, async (tx) => {
          await findProject(tx, id);
          await tx.project.update({ where: { id }, data: input });
          await recordAudit(tx, context, {
            action: 'project.updated',
            targetType: 'project',
            targetId: id,
            metadata: input,
          });
          return presentProject(await findProject(tx, id));
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError(409, 'CONFLICT', 'This short name is already taken');
        }
        throw error;
      }
    },

    /** Hidden at once, erased 30 days later. */
    async remove(context: TenantContext, id: string): Promise<void> {
      const keys = await withTenant(db, context, async (tx) => {
        await findProject(tx, id);
        await tx.project.update({ where: { id }, data: { deletedAt: now() } });
        await recordAudit(tx, context, {
          action: 'project.deleted',
          targetType: 'project',
          targetId: id,
        });
        return activePrefixes(tx, { environment: { projectId: id } });
      });
      await keyCache.forget(keys);
    },

    async updateEnvironment(
      context: TenantContext,
      id: string,
      input: z.infer<typeof updateEnvironmentSchema>,
    ) {
      const { environment, keys } = await withTenant(db, context, async (tx) => {
        await findEnvironment(tx, id);
        const updated = await tx.environment.update({ where: { id }, data: input });
        await recordAudit(tx, context, {
          action: 'environment.updated',
          targetType: 'environment',
          targetId: id,
          metadata: input,
        });
        return {
          environment: presentEnvironment(updated),
          keys: await activePrefixes(tx, { environmentId: id }),
        };
      });
      await keyCache.forget(keys);
      return environment;
    },

    listApiKeys: (context: TenantContext, environmentId: string, { limit, cursor }: PageQuery) =>
      withTenant(db, context, async (tx) => {
        await findEnvironment(tx, environmentId);
        const rows = await tx.aPIKey.findMany({
          where: { ...cursorFilter(cursor), environmentId },
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        return toPage(rows, limit, presentApiKey);
      }),

    createApiKey: (context: TenantContext, environmentId: string, name: string) =>
      withTenant(db, context, async (tx) => {
        const environment = await findEnvironment(tx, environmentId);
        if (environment.type === 'PRODUCTION' && !can(context.role, 'api_key:write_production')) {
          throw new AppError(403, 'FORBIDDEN', 'Production keys need the Admin role');
        }
        const { key, prefix, secretHash } = createApiKey(environment.type);
        const row = await tx.aPIKey.create({
          data: {
            organizationId: context.organizationId,
            environmentId,
            name,
            prefix,
            secretHash,
            createdById: context.userId,
          },
        });
        await recordAudit(tx, context, {
          action: 'api_key.created',
          targetType: 'api_key',
          targetId: row.id,
          metadata: { name, prefix },
        });
        return { ...presentApiKey(row), key };
      }),

    /** Open to developers even for production: a leaked key must be stopped without delay. */
    async revokeApiKey(context: TenantContext, id: string): Promise<void> {
      const prefix = await withTenant(db, context, async (tx) => {
        const [revoked] = await tx.aPIKey.updateManyAndReturn({
          where: { id, revokedAt: null },
          data: { revokedAt: now() },
        });
        if (!revoked) throw notFound();
        await recordAudit(tx, context, {
          action: 'api_key.revoked',
          targetType: 'api_key',
          targetId: id,
        });
        return revoked.prefix;
      });
      await keyCache.forget([prefix]);
    },
  };
}

/** Keys that may still be cached by ingestion and must stop working now. */
export async function activePrefixes(
  tx: TenantTransaction,
  where: Prisma.APIKeyWhereInput,
): Promise<string[]> {
  const keys = await tx.aPIKey.findMany({
    where: { ...where, revokedAt: null },
    select: { prefix: true },
  });
  return keys.map((key) => key.prefix);
}

const presentEnvironment = (row: Environment) => ({
  id: row.id,
  type: row.type,
  monitoringEnabled: row.monitoringEnabled,
  rawRetentionDays: row.rawRetentionDays,
  scanSchedule: row.scanSchedule === 'off' ? ('off' as const) : ('daily' as const),
  securityScore: row.securityScore,
  lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
});

const presentProject = (row: Project & { environments: Environment[] }) => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  description: row.description,
  createdAt: row.createdAt.toISOString(),
  environments: row.environments.map(presentEnvironment),
});

const presentApiKey = (row: APIKey) => ({
  id: row.id,
  name: row.name,
  prefix: row.prefix,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  revokedAt: row.revokedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});
