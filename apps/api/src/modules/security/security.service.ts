import { createHash } from 'node:crypto';
import type {
  createScanSchema,
  findingsQuerySchema,
  updateFindingSchema,
} from '@sentinelapi/shared';
import {
  withTenant,
  type Endpoint,
  type PrismaClient,
  type SecurityFinding,
  type SecurityScan,
  type TenantContext,
  type TenantTransaction,
} from '@sentinelapi/database';
import type { z } from 'zod';
import { AppError, notFound } from '../../platform/errors.js';
import type { RateLimiter } from '../../platform/rate-limit.js';
import { recordAudit } from '../audit/index.js';
import { parseSpec, summarizeSpec } from './openapi.js';
import { createScan, recomputeScore, RULE_COUNT, RULE_TITLES } from './scan.js';
import type { ScanQueue } from './scan-queue.js';

const SCAN_LIMIT = { scope: 'scan:environment', max: 10, windowSeconds: 3600 };
const MAX_FINDINGS = 500;

interface Dependencies {
  db: PrismaClient;
  scans: ScanQueue;
  limiter: RateLimiter;
  now: () => Date;
}

export type SecurityService = ReturnType<typeof createSecurityService>;

export function createSecurityService({ db, scans, limiter, now }: Dependencies) {
  async function assertEnvironment(tx: TenantTransaction, id: string, projectId?: string) {
    const environment = await tx.environment.findFirst({
      where: { id, ...(projectId && { projectId }), project: { deletedAt: null } },
      include: { monitoredTarget: true },
    });
    if (!environment) throw notFound();
    return environment;
  }

  async function findFinding(tx: TenantTransaction, id: string) {
    const finding = await tx.securityFinding.findFirst({
      where: { id, environment: { project: { deletedAt: null } } },
      include: { endpoint: true },
    });
    if (!finding) throw notFound();
    return finding;
  }

  return {
    async startScan(
      context: TenantContext,
      projectId: string,
      input: z.infer<typeof createScanSchema>,
    ) {
      const { environmentId, includeSafeChecks } = input;
      const scan = await withTenant(db, context, async (tx) => {
        const environment = await assertEnvironment(tx, environmentId, projectId);
        if (includeSafeChecks && !environment.monitoredTarget?.verifiedAt) {
          throw new AppError(
            409,
            'TARGET_NOT_VERIFIED',
            'Safe checks need a host whose control you proved, in the project settings',
          );
        }
        return createScan(
          tx,
          { organizationId: context.organizationId, environmentId },
          'MANUAL',
          context.userId,
        );
      });
      await limiter.consume(SCAN_LIMIT, environmentId);
      await scans.add({
        organizationId: context.organizationId,
        scanId: scan.id,
        includeSafeChecks,
      });
      return presentScan(scan);
    },

    listScans: (context: TenantContext, projectId: string, environmentId: string) =>
      withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId, projectId);
        const rows = await tx.securityScan.findMany({
          where: { environmentId },
          orderBy: { id: 'desc' },
          take: 20,
        });
        return { data: rows.map(presentScan) };
      }),

    getScan: (context: TenantContext, id: string) =>
      withTenant(db, context, async (tx) => {
        const scan = await tx.securityScan.findFirst({
          where: { id, environment: { project: { deletedAt: null } } },
        });
        if (!scan) throw notFound();
        return presentScan(scan);
      }),

    listFindings: (
      context: TenantContext,
      projectId: string,
      query: z.infer<typeof findingsQuerySchema>,
    ) =>
      withTenant(db, context, async (tx) => {
        const { environmentId, severity, status, ruleId } = query;
        await assertEnvironment(tx, environmentId, projectId);
        const rows = await tx.securityFinding.findMany({
          where: {
            environmentId,
            ...(severity && { severity: { in: severity } }),
            ...(status && { status: { in: status } }),
            ...(ruleId && { ruleId }),
          },
          include: { endpoint: true },
          // The enum is declared from CRITICAL to INFORMATIONAL.
          orderBy: [{ severity: 'asc' }, { detectedAt: 'desc' }],
          take: MAX_FINDINGS + 1,
        });
        return {
          data: rows.slice(0, MAX_FINDINGS).map(presentFinding),
          truncated: rows.length > MAX_FINDINGS,
        };
      }),

    getFinding: (context: TenantContext, id: string) =>
      withTenant(db, context, async (tx) => presentDetail(await findFinding(tx, id))),

    updateFinding: (
      context: TenantContext,
      id: string,
      input: z.infer<typeof updateFindingSchema>,
    ) =>
      withTenant(db, context, async (tx) => {
        const finding = await findFinding(tx, id);
        if (finding.status === 'FIXED') {
          throw new AppError(
            409,
            'CONFLICT',
            'This was fixed. The next scan reopens it if it comes back',
          );
        }
        const updated = await tx.securityFinding.update({
          where: { id },
          data: { status: input.status, statusNote: input.note ?? null },
          include: { endpoint: true },
        });
        await recordAudit(tx, context, {
          action: 'finding.status_changed',
          targetType: 'finding',
          targetId: id,
          metadata: { from: finding.status, to: input.status, ruleId: finding.ruleId },
        });
        await recomputeScore(tx, finding.environmentId);
        return presentDetail(updated);
      }),

    score: (context: TenantContext, projectId: string, environmentId: string) =>
      withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId, projectId);
        const lastScan = await tx.securityScan.findFirst({
          where: { environmentId, status: 'COMPLETED' },
          orderBy: { id: 'desc' },
        });
        const { score, deductions } = await recomputeScore(tx, environmentId);
        const acceptedRisks = await tx.securityFinding.count({
          where: { environmentId, status: 'ACCEPTED_RISK' },
        });
        const skipped = Object.entries((lastScan?.checksSkipped ?? {}) as Record<string, string>);
        return {
          score,
          scoreVersion: 1,
          checksTotal: RULE_COUNT,
          checksRun: lastScan?.checksRun ?? 0,
          skipped: skipped.map(([ruleId, reason]) => ({
            ruleId,
            reason,
            title: RULE_TITLES.get(ruleId) ?? ruleId,
          })),
          deductions: deductions.map((d) => ({
            ...d,
            title: RULE_TITLES.get(d.ruleId) ?? d.ruleId,
          })),
          acceptedRisks,
          lastScan: lastScan && presentScan(lastScan),
        };
      }),

    listSpecs: (context: TenantContext, environmentId: string) =>
      withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId);
        const rows = await tx.apiSpec.findMany({
          where: { environmentId },
          orderBy: { createdAt: 'desc' },
          take: 20,
        });
        return { data: rows.map(presentSpec) };
      }),

    /** Saves the document without example values, then scans with it. */
    async uploadSpec(context: TenantContext, environmentId: string, content: string) {
      const { document, version } = parseSpec(content);
      const contentHash = new Uint8Array(
        createHash('sha256').update(JSON.stringify(document)).digest(),
      );
      const { spec, scan } = await withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId);
        const existing = await tx.apiSpec.findFirst({ where: { environmentId, contentHash } });
        const saved =
          existing ??
          (await tx.apiSpec.create({
            data: {
              organizationId: context.organizationId,
              environmentId,
              contentHash,
              openapiVersion: version,
              document: document as never,
              uploadedById: context.userId,
            },
          }));
        // Uploading the same file again makes it the current one.
        if (existing)
          await tx.apiSpec.update({ where: { id: existing.id }, data: { createdAt: now() } });
        await recordAudit(tx, context, {
          action: 'api_spec.uploaded',
          targetType: 'environment',
          targetId: environmentId,
          metadata: { version, operations: summarizeSpec(document).operations.length },
        });
        const ref = { organizationId: context.organizationId, environmentId };
        return { spec: saved, scan: await createScan(tx, ref, 'SPEC_UPLOADED', context.userId) };
      });
      await scans.add({
        organizationId: context.organizationId,
        scanId: scan.id,
        includeSafeChecks: false,
      });
      return presentSpec(spec);
    },
  };
}

const presentScan = (scan: SecurityScan) => ({
  id: scan.id,
  environmentId: scan.environmentId,
  trigger: scan.trigger,
  status: scan.status,
  sources: scan.sources,
  checksRun: scan.checksRun,
  checksSkipped: (scan.checksSkipped ?? {}) as Record<string, string>,
  score: scan.score,
  engineVersion: scan.engineVersion,
  createdAt: scan.createdAt.toISOString(),
  completedAt: scan.completedAt?.toISOString() ?? null,
});

const presentFinding = (row: SecurityFinding & { endpoint: Endpoint | null }) => ({
  id: row.id,
  environmentId: row.environmentId,
  ruleId: row.ruleId,
  title: row.title,
  severity: row.severity,
  status: row.status,
  source: row.source,
  description: row.description,
  endpoint: row.endpoint
    ? { id: row.endpoint.id, method: row.endpoint.method, route: row.endpoint.route }
    : null,
  affectedConfig: row.affectedConfig,
  detectedAt: row.detectedAt.toISOString(),
  lastSeenAt: row.lastSeenAt.toISOString(),
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
});

const presentDetail = (row: SecurityFinding & { endpoint: Endpoint | null }) => ({
  ...presentFinding(row),
  impact: row.impact,
  remediation: row.remediation,
  evidence: row.evidence as Record<string, unknown>,
  statusNote: row.statusNote,
  lastScanId: row.lastScanId,
});

const presentSpec = (row: {
  id: string;
  openapiVersion: string;
  document: unknown;
  createdAt: Date;
}) => {
  const document = row.document as Record<string, unknown>;
  const info = (document.info ?? {}) as { title?: unknown };
  return {
    id: row.id,
    openapiVersion: row.openapiVersion,
    title: typeof info.title === 'string' ? info.title : null,
    operations: summarizeSpec(document).operations.length,
    createdAt: row.createdAt.toISOString(),
  };
};
