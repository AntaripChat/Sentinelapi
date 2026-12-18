import { createHash } from 'node:crypto';
import {
  ENGINE_VERSION,
  RULES,
  runRules,
  securityScore,
  SCORE_VERSION,
  type Finding,
  type Source,
} from '@sentinelapi/security-engine';
import {
  TenantScope,
  withTenant,
  type Prisma,
  type PrismaClient,
  type ScanTrigger,
  type TenantTransaction,
} from '@sentinelapi/database';
import type { EnvironmentRef } from '@sentinelapi/database/system';
import type { SafeHttpClient } from '../../platform/safe-http.js';
import { gatherEvidence, runSafeChecks } from './evidence.js';

export interface ScanJob {
  organizationId: string;
  scanId: string;
  includeSafeChecks: boolean;
}

/** Same rule and same place: same finding, across scans. */
const fingerprint = (finding: Finding): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(createHash('sha256').update(`${finding.ruleId}\n${finding.key}`).digest());

/** Recalculates the score from the current findings and saves it on the environment. */
export async function recomputeScore(tx: TenantTransaction, environmentId: string) {
  const findings = await tx.securityFinding.findMany({
    where: { environmentId },
    select: { ruleId: true, severity: true, status: true },
  });
  const anyScan = await tx.securityScan.findFirst({
    where: { environmentId, status: 'COMPLETED' },
    select: { id: true },
  });
  const result = securityScore(findings);
  const score = anyScan ? result.score : null;
  await tx.environment.update({
    where: { id: environmentId },
    data: { securityScore: score, scoreVersion: SCORE_VERSION },
  });
  return { ...result, score };
}

/** Creates a queued scan. The caller adds the job once the transaction is done. */
export async function createScan(
  tx: TenantTransaction,
  ref: EnvironmentRef,
  trigger: ScanTrigger,
  requestedById: string | null,
) {
  return tx.securityScan.create({
    data: {
      organizationId: ref.organizationId,
      environmentId: ref.environmentId,
      trigger,
      requestedById,
      engineVersion: ENGINE_VERSION,
    },
  });
}

/**
 * Runs the rules and brings the findings up to date:
 * - a new problem becomes an OPEN finding
 * - a known problem is updated, and reopened if it had been fixed
 * - a problem that is gone becomes FIXED, but only if its rule really ran this time
 * Decisions of people (accepted risk, false positive) stay as they are.
 */
export async function runScan(
  db: PrismaClient,
  http: SafeHttpClient,
  job: ScanJob,
  now: () => Date,
): Promise<void> {
  const scope = TenantScope.forJob(job.organizationId);
  const started = await withTenant(db, scope, async (tx) => {
    const { count } = await tx.securityScan.updateMany({
      where: { id: job.scanId, status: { in: ['QUEUED', 'RUNNING'] } },
      data: { status: 'RUNNING', startedAt: now() },
    });
    if (count === 0) return null;
    const scan = await tx.securityScan.findUniqueOrThrow({ where: { id: job.scanId } });
    return { scan, ...(await gatherEvidence(tx, scan.environmentId, now())) };
  });
  if (!started) return;

  const { scan, evidence, target } = started;
  try {
    // Network calls happen outside any transaction.
    if (job.includeSafeChecks && target) evidence.safeChecks = await runSafeChecks(http, target);
    const outcomes = runRules(evidence);
    const sources = new Set<Source>();
    if (evidence.posture) sources.add('SDK_POSTURE');
    if (evidence.spec) sources.add('OPENAPI_SPEC');
    if (evidence.traffic) sources.add('TELEMETRY');
    if (evidence.safeChecks) sources.add('SAFE_HTTP_CHECK');

    await withTenant(db, scope, async (tx) => {
      const at = now();
      const { environmentId } = scan;
      const endpoints = await tx.endpoint.findMany({
        where: { environmentId },
        select: { id: true, method: true, route: true },
      });
      const endpointIds = new Map(endpoints.map((e) => [`${e.method} ${e.route}`, e.id]));
      const seen: Uint8Array<ArrayBuffer>[] = [];

      for (const finding of outcomes.flatMap((o) => (o.status === 'ran' ? o.findings : []))) {
        const hash = fingerprint(finding);
        seen.push(hash);
        const endpointId = finding.endpoint
          ? (endpointIds.get(`${finding.endpoint.method} ${finding.endpoint.route}`) ?? null)
          : null;
        const fields = {
          lastScanId: scan.id,
          endpointId,
          title: finding.title,
          severity: finding.severity,
          source: finding.source,
          description: finding.description,
          impact: finding.impact,
          remediation: finding.remediation,
          affectedConfig:
            finding.affectedConfig ??
            (finding.endpoint && !endpointId
              ? `${finding.endpoint.method} ${finding.endpoint.route}`
              : null),
          evidence: finding.evidence as Prisma.InputJsonObject,
          lastSeenAt: at,
        };
        const existing = await tx.securityFinding.findFirst({
          where: { environmentId, fingerprint: hash },
        });
        if (!existing) {
          await tx.securityFinding.create({
            data: {
              ...fields,
              organizationId: scan.organizationId,
              environmentId,
              ruleId: finding.ruleId,
              fingerprint: hash,
              detectedAt: at,
            },
          });
        } else {
          const reopened = existing.status === 'FIXED';
          await tx.securityFinding.update({
            where: { id: existing.id },
            data: {
              ...fields,
              ...(reopened && { status: 'OPEN', resolvedAt: null, statusNote: null }),
            },
          });
        }
      }

      const ran = outcomes.filter((o) => o.status === 'ran').map((o) => o.ruleId);
      await tx.securityFinding.updateMany({
        where: {
          environmentId,
          ruleId: { in: ran },
          status: { in: ['OPEN', 'ACKNOWLEDGED'] },
          NOT: seen.length > 0 ? { fingerprint: { in: seen } } : undefined,
        },
        data: { status: 'FIXED', resolvedAt: at, lastScanId: scan.id },
      });

      const skipped = Object.fromEntries(
        outcomes.flatMap((o) => (o.status === 'skipped' ? [[o.ruleId, o.reason]] : [])),
      );
      await tx.securityScan.update({
        where: { id: scan.id },
        data: {
          status: 'COMPLETED',
          completedAt: at,
          checksRun: ran.length,
          checksSkipped: skipped,
          sources: [...sources],
        },
      });
      const { score } = await recomputeScore(tx, environmentId);
      await tx.securityScan.update({ where: { id: scan.id }, data: { score } });
    });
  } catch (error) {
    await withTenant(db, scope, (tx) =>
      tx.securityScan.update({
        where: { id: scan.id },
        data: { status: 'FAILED', completedAt: now(), errorCode: 'internal_error' },
      }),
    );
    throw error;
  }
}

export const RULE_TITLES = new Map(RULES.map((rule) => [rule.id, rule.title]));
export const RULE_COUNT = RULES.length;
