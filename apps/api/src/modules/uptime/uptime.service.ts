import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import type { setTargetSchema, verifyTargetSchema } from '@sentinelapi/shared';
import {
  TenantScope,
  withTenant,
  type MonitoredTarget,
  type PrismaClient,
  type TenantContext,
  type TenantTransaction,
} from '@sentinelapi/database';
import type { EnvironmentRef } from '@sentinelapi/database/system';
import type { z } from 'zod';
import { AppError, notFound } from '../../platform/errors.js';
import type { RateLimiter } from '../../platform/rate-limit.js';
import { SafeHttpError, type SafeHttpClient } from '../../platform/safe-http.js';
import { recordAudit } from '../audit/index.js';

const VERIFY_LIMIT = { scope: 'verify-target:environment', max: 10, windowSeconds: 3600 };
const WELL_KNOWN_PATH = '/.well-known/sentinelapi-verification.txt';
const DNS_TIMEOUT_MS = 5_000;

interface Dependencies {
  db: PrismaClient;
  http: SafeHttpClient;
  limiter: RateLimiter;
  now: () => Date;
  readTxt?: (name: string) => Promise<string[][]>;
}

export type UptimeService = ReturnType<typeof createUptimeService>;

const REASONS: Record<SafeHttpError['reason'], string> = {
  invalid_url: 'Use a plain web address without a user name or special port',
  blocked_address: 'This host points to a private or reserved address',
  dns: 'This host name could not be found',
  timeout: 'The host did not answer in time',
  tls: 'The host has a certificate problem',
  connection: 'The connection to the host failed',
};

/** Proves control of a host by a DNS record or a file. Also used for the weekly repeat. */
export async function proveControl(
  http: SafeHttpClient,
  target: Pick<MonitoredTarget, 'baseUrl' | 'verificationToken' | 'verificationMethod'>,
  readTxt: (name: string) => Promise<string[][]> = resolveTxt,
): Promise<{ proven: boolean; detail?: string }> {
  const { dnsName, dnsValue, fileUrl, fileContent } = instructions(target);
  if (target.verificationMethod === 'DNS_TXT') {
    const timeout = new Promise<string[][]>((resolve) => {
      setTimeout(() => resolve([]), DNS_TIMEOUT_MS).unref();
    });
    const records = await Promise.race([readTxt(dnsName).catch(() => []), timeout]);
    // Long records arrive in pieces that belong together.
    return { proven: records.some((parts) => parts.join('').trim() === dnsValue) };
  }
  try {
    const response = await http.get(fileUrl);
    return { proven: response.status === 200 && response.body.trim() === fileContent };
  } catch (error) {
    if (error instanceof SafeHttpError) return { proven: false, detail: REASONS[error.reason] };
    throw error;
  }
}

function instructions(target: Pick<MonitoredTarget, 'baseUrl' | 'verificationToken'>) {
  const url = new URL(target.baseUrl);
  return {
    dnsName: `_sentinelapi.${url.hostname}`,
    dnsValue: `sentinelapi-verification=${target.verificationToken}`,
    fileUrl: new URL(WELL_KNOWN_PATH, url).href,
    fileContent: target.verificationToken,
  };
}

const present = (target: MonitoredTarget) => ({
  baseUrl: target.baseUrl,
  healthPath: target.healthPath,
  checkIntervalSeconds: target.checkIntervalSeconds,
  uptimeEnabled: target.uptimeEnabled,
  safeChecksEnabled: target.safeChecksEnabled,
  verifiedAt: target.verifiedAt?.toISOString() ?? null,
  verification: instructions(target),
});

export function createUptimeService({ db, http, limiter, now, readTxt }: Dependencies) {
  async function assertEnvironment(tx: TenantTransaction, id: string) {
    const found = await tx.environment.findFirst({
      where: { id, project: { deletedAt: null } },
      select: { id: true },
    });
    if (!found) throw notFound();
  }
  const findTarget = (tx: TenantTransaction, environmentId: string) =>
    tx.monitoredTarget.findFirst({ where: { environmentId } });

  return {
    getTarget: (context: TenantContext, environmentId: string) =>
      withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId);
        const target = await findTarget(tx, environmentId);
        return { target: target && present(target) };
      }),

    async setTarget(
      context: TenantContext,
      environmentId: string,
      input: z.infer<typeof setTargetSchema>,
    ) {
      // Checked first: whether the host exists must not depend on whose environment this is.
      await withTenant(db, context, (tx) => assertEnvironment(tx, environmentId));
      const baseUrl = new URL(input.baseUrl).origin;
      try {
        await http.assertAllowed(input.baseUrl);
      } catch (error) {
        if (!(error instanceof SafeHttpError)) throw error;
        throw new AppError(400, 'VALIDATION_FAILED', REASONS[error.reason]);
      }
      return withTenant(db, context, async (tx) => {
        const existing = await findTarget(tx, environmentId);
        const settings = { ...input, baseUrl };
        let target: MonitoredTarget;
        if (existing) {
          // Proof counts for one host only.
          const reset = existing.baseUrl !== baseUrl && {
            verifiedAt: null,
            verificationMethod: null,
            authorizedById: null,
            verificationToken: newToken(),
          };
          target = await tx.monitoredTarget.update({
            where: { id: existing.id },
            data: { ...settings, ...reset },
          });
        } else {
          target = await tx.monitoredTarget.create({
            data: {
              ...settings,
              environmentId,
              organizationId: context.organizationId,
              verificationToken: newToken(),
            },
          });
        }
        await recordAudit(tx, context, {
          action: 'target.updated',
          targetType: 'environment',
          targetId: environmentId,
          metadata: settings,
        });
        return { target: present(target) };
      });
    },

    removeTarget: (context: TenantContext, environmentId: string) =>
      withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId);
        const { count } = await tx.monitoredTarget.deleteMany({ where: { environmentId } });
        if (count === 0) throw notFound();
        await recordAudit(tx, context, {
          action: 'target.removed',
          targetType: 'environment',
          targetId: environmentId,
        });
      }),

    async verifyTarget(
      context: TenantContext,
      environmentId: string,
      { method }: z.infer<typeof verifyTargetSchema>,
    ) {
      const target = await withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId);
        return findTarget(tx, environmentId);
      });
      if (!target) throw notFound();
      await limiter.consume(VERIFY_LIMIT, environmentId);
      const result = await proveControl(http, { ...target, verificationMethod: method }, readTxt);
      if (!result.proven) {
        const expected =
          method === 'DNS_TXT'
            ? 'The DNS record was not found. New records can take a while to appear'
            : 'The file was not found, or its content is different';
        throw new AppError(409, 'TARGET_NOT_VERIFIED', result.detail ?? expected);
      }
      return withTenant(db, context, async (tx) => {
        const { count } = await tx.monitoredTarget.updateMany({
          // The host may have been changed while we were checking the old one.
          where: { id: target.id, baseUrl: target.baseUrl },
          data: {
            verifiedAt: now(),
            verificationMethod: method,
            authorizedById: context.userId,
          },
        });
        if (count === 0) throw new AppError(409, 'CONFLICT', 'The address changed. Try again');
        await recordAudit(tx, context, {
          action: 'target.verified',
          targetType: 'environment',
          targetId: environmentId,
          metadata: { baseUrl: target.baseUrl, method, authorizationConfirmed: true },
        });
        const verified = await tx.monitoredTarget.findUniqueOrThrow({ where: { id: target.id } });
        return { target: present(verified) };
      });
    },

    uptime: (context: TenantContext, environmentId: string, range: { from: string; to: string }) =>
      withTenant(db, context, async (tx) => {
        await assertEnvironment(tx, environmentId);
        const where = {
          target: { environmentId },
          checkedAt: { gte: new Date(range.from), lt: new Date(range.to) },
        };
        const groups = await tx.uptimeCheck.groupBy({ by: ['isUp'], where, _count: true });
        const count = (isUp: boolean) => groups.find((g) => g.isUp === isUp)?._count ?? 0;
        const checks = count(true) + count(false);
        const recent = await tx.uptimeCheck.findMany({
          where,
          orderBy: { checkedAt: 'desc' },
          take: 60,
        });
        return {
          checks,
          uptime: checks === 0 ? null : count(true) / checks,
          recent: recent.map((check) => ({
            checkedAt: check.checkedAt.toISOString(),
            isUp: check.isUp,
            statusCode: check.statusCode,
            latencyMs: check.latencyMs,
            failureReason: check.failureReason,
          })),
        };
      }),
  };
}

const newToken = () => randomBytes(24).toString('base64url');

/** Share of successful checks per environment. Environments without checks are left out. */
export async function uptimeSince(
  tx: TenantTransaction,
  environmentIds: string[],
  since: Date,
): Promise<Map<string, number>> {
  const targets = await tx.monitoredTarget.findMany({
    where: { environmentId: { in: environmentIds } },
    select: { id: true, environmentId: true },
  });
  const result = new Map<string, number>();
  for (const target of targets) {
    const groups = await tx.uptimeCheck.groupBy({
      by: ['isUp'],
      where: { targetId: target.id, checkedAt: { gte: since } },
      _count: true,
    });
    const total = groups.reduce((sum, group) => sum + group._count, 0);
    const up = groups.find((group) => group.isUp)?._count ?? 0;
    if (total > 0) result.set(target.environmentId, up / total);
  }
  return result;
}

/** One check. A failed check is a result to save, not an error to retry. */
export async function checkTarget(
  db: PrismaClient,
  http: SafeHttpClient,
  ref: EnvironmentRef,
  checkedAt: Date,
): Promise<void> {
  const scope = TenantScope.forJob(ref.organizationId);
  const target = await withTenant(db, scope, (tx) =>
    tx.monitoredTarget.findFirst({
      where: { environmentId: ref.environmentId, uptimeEnabled: true, verifiedAt: { not: null } },
    }),
  );
  if (!target) return;

  let result: { isUp: boolean; statusCode?: number; latencyMs?: number; failureReason?: string };
  try {
    const { status, latencyMs } = await http.get(new URL(target.healthPath, target.baseUrl).href);
    const isUp = status >= 200 && status < 400;
    result = { isUp, statusCode: status, latencyMs, ...(!isUp && { failureReason: 'status' }) };
  } catch (error) {
    if (!(error instanceof SafeHttpError)) throw error;
    result = { isUp: false, failureReason: error.reason };
  }
  await withTenant(db, scope, (tx) =>
    tx.uptimeCheck.createMany({
      data: [{ targetId: target.id, organizationId: ref.organizationId, checkedAt, ...result }],
      skipDuplicates: true,
    }),
  );
}

const DAY_MS = 86_400_000;

/**
 * Repeats the proof. A host that changes hands must not be monitored for its former owner, but a
 * short outage should not end monitoring either, so it has a week of daily attempts.
 */
export async function repeatVerification(
  db: PrismaClient,
  http: SafeHttpClient,
  ref: EnvironmentRef,
  now: Date,
): Promise<void> {
  const scope = TenantScope.forJob(ref.organizationId);
  const target = await withTenant(db, scope, (tx) =>
    tx.monitoredTarget.findFirst({ where: { environmentId: ref.environmentId } }),
  );
  if (!target?.verifiedAt) return;
  const { proven } = await proveControl(http, target);
  const expired = now.getTime() - target.verifiedAt.getTime() > 14 * DAY_MS;
  if (!proven && !expired) return;
  await withTenant(db, scope, (tx) =>
    tx.monitoredTarget.updateMany({
      where: { id: target.id, baseUrl: target.baseUrl },
      data: { verifiedAt: proven ? now : null },
    }),
  );
}
