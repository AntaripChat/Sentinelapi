import type { AlertRule, TenantTransaction } from '@sentinelapi/database';
import { floorTo, queryTotals, summarize } from '../monitoring/index.js';
import type { Observation } from '../alerts/index.js';

/** A value must fall below this share of the threshold to count as normal, so alerts do not flap. */
const RECOVERY_SHARE = 0.8;
const CHECKS_TO_RECOVER = 3;
/** Leaves time for the last batches of a minute to arrive and be saved. */
const SETTLE_MS = 15_000;
const HOUR_SECONDS = 3600;
const DAY_MS = 86_400_000;
const BASELINE_DAYS = 7;

interface Input {
  tx: TenantTransaction;
  rule: AlertRule;
  environmentId: string;
  now: Date;
}

/** Null means "nothing can be said", for example because no uptime check is set up. */
type Evaluator = (input: Input) => Promise<Observation | null>;

const minutes = (seconds: number) => `${seconds / 60} minutes`;
const percent = (share: number) => `${Number((share * 100).toFixed(1))}%`;

const classify = (value: number, threshold: number): Observation['state'] =>
  value > threshold ? 'breached' : value <= threshold * RECOVERY_SHARE ? 'normal' : 'unclear';

async function recentMetrics({ tx, rule, environmentId, now }: Input) {
  const to = floorTo(new Date(now.getTime() - SETTLE_MS), 60);
  const from = new Date(to.getTime() - rule.windowSeconds * 1000);
  const totals = await queryTotals(tx, {
    organizationId: rule.organizationId,
    environmentId,
    from,
    to,
    granularity: 'MINUTE',
  });
  const summary = summarize(totals);
  return { summary, window: { from: from.toISOString(), to: to.toISOString() } };
}

/** With very little traffic one bad request would look like a crisis, so nothing is concluded. */
const tooFewRequests = (requests: number, evidence: object): Observation => ({
  state: 'normal',
  reason: `Only ${requests} requests were received, too few to judge.`,
  evidence: { ...evidence, requests },
  checksToRecover: CHECKS_TO_RECOVER,
});

const errorRate: Evaluator = async (input) => {
  const { rule } = input;
  const { summary, window } = await recentMetrics(input);
  const { requests, failed, errorRate: rate } = summary;
  if (rate === null || requests < rule.minSampleSize) return tooFewRequests(requests, { window });
  return {
    state: classify(rate, rule.threshold),
    reason: `${failed} of ${requests} requests failed in the last ${minutes(rule.windowSeconds)} (${percent(rate)}, limit ${percent(rule.threshold)}).`,
    evidence: { observed: rate, threshold: rule.threshold, requests, failed, window },
    checksToRecover: CHECKS_TO_RECOVER,
  };
};

const latency: Evaluator = async (input) => {
  const { rule } = input;
  const { summary, window } = await recentMetrics(input);
  const { requests, p95Ms } = summary;
  if (p95Ms === null || requests < rule.minSampleSize) return tooFewRequests(requests, { window });
  return {
    state: classify(p95Ms, rule.threshold),
    reason: `5% of ${requests} requests took longer than ${Math.round(p95Ms)} ms in the last ${minutes(rule.windowSeconds)} (limit ${rule.threshold} ms).`,
    evidence: { observed: p95Ms, threshold: rule.threshold, requests, window },
    checksToRecover: CHECKS_TO_RECOVER,
  };
};

const downtime: Evaluator = async ({ tx, rule, environmentId, now }) => {
  const needed = Math.round(rule.threshold);
  const checks = await tx.uptimeCheck.findMany({
    // Old results say nothing about now, for example after checks were switched off.
    where: { target: { environmentId }, checkedAt: { gte: new Date(now.getTime() - 3 * 600_000) } },
    orderBy: { checkedAt: 'desc' },
    take: needed,
  });
  const latest = checks[0];
  if (!latest) return null;
  const evidence = {
    checks: checks.map((check) => ({
      at: check.checkedAt.toISOString(),
      up: check.isUp,
      status: check.statusCode,
      problem: check.failureReason,
    })),
  };
  if (checks.length >= needed && checks.every((check) => !check.isUp)) {
    const problem =
      latest.failureReason === 'status'
        ? `it answered with status ${latest.statusCode ?? 'unknown'}`
        : `the request failed (${latest.failureReason ?? 'unknown'})`;
    return {
      state: 'breached',
      reason: `The last ${needed} uptime checks failed; most recently ${problem}. Checks run from one location, so a network problem in between can look the same.`,
      evidence,
      checksToRecover: 2,
    };
  }
  return {
    state: checks.every((check) => check.isUp) ? 'normal' : 'unclear',
    reason: 'The last uptime checks succeeded.',
    evidence,
    checksToRecover: 1,
  };
};

/** Compares the last full hour with the same hour on the last seven days. */
const volumeChange: Evaluator = async ({ tx, rule, environmentId, now }) => {
  const to = floorTo(new Date(now.getTime() - 5 * 60_000), HOUR_SECONDS);
  const from = new Date(to.getTime() - HOUR_SECONDS * 1000);
  const { organizationId } = rule;
  const countRequests = async (start: Date, granularity: 'MINUTE' | 'HOUR') => {
    const end = new Date(start.getTime() + HOUR_SECONDS * 1000);
    const filter = { organizationId, environmentId, from: start, to: end, granularity };
    return (await queryTotals(tx, filter)).requests;
  };
  let sum = 0;
  for (let day = 1; day <= BASELINE_DAYS; day += 1) {
    const start = new Date(from.getTime() - day * DAY_MS);
    sum += await countRequests(start, 'HOUR');
    const isOldest = day === BASELINE_DAYS;
    // Without a week of history there is no "usual".
    if (isOldest && !(await hasHistoryBefore(tx, environmentId, start))) return null;
  }
  const usual = sum / BASELINE_DAYS;
  if (usual < rule.minSampleSize) return tooFewRequests(Math.round(usual), {});
  const requests = await countRequests(from, 'MINUTE');
  const share = requests / usual;
  return {
    state:
      share < rule.threshold ? 'breached' : share >= rule.threshold * 1.2 ? 'normal' : 'unclear',
    reason: `${requests} requests in the last full hour. The same hour had ${Math.round(usual)} on average over the last 7 days (${percent(share)} of normal, limit ${percent(rule.threshold)}).`,
    evidence: {
      observed: share,
      threshold: rule.threshold,
      requests,
      usual,
      hour: from.toISOString(),
    },
    checksToRecover: 1,
  };
};

async function hasHistoryBefore(tx: TenantTransaction, environmentId: string, date: Date) {
  const row = await tx.endpointMetric.findFirst({
    where: { environmentId, granularity: 'HOUR', bucketStart: { lte: date } },
    select: { bucketStart: true },
  });
  return row !== null;
}

/** Open critical findings. The alert lists them, and closes when none is left. */
const criticalFinding: Evaluator = async ({ tx, environmentId }) => {
  const findings = await tx.securityFinding.findMany({
    where: { environmentId, severity: 'CRITICAL', status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    select: {
      id: true,
      title: true,
      affectedConfig: true,
      endpoint: { select: { method: true, route: true } },
    },
    orderBy: { detectedAt: 'asc' },
    take: 20,
  });
  const where = (f: (typeof findings)[number]) =>
    f.endpoint
      ? ` on ${f.endpoint.method} ${f.endpoint.route}`
      : f.affectedConfig
        ? ` (${f.affectedConfig})`
        : '';
  return {
    state: findings.length > 0 ? 'breached' : 'normal',
    reason:
      findings.length > 0
        ? `${findings.length} critical security finding${findings.length > 1 ? 's are' : ' is'} open: ${findings.map((f) => `${f.title}${where(f)}`).join('; ')}.`
        : 'No critical security finding is open.',
    evidence: { findings: findings.map((f) => f.id) },
    checksToRecover: 1,
  };
};

export const EVALUATORS: Partial<Record<AlertRule['type'], Evaluator>> = {
  DOWNTIME: downtime,
  ERROR_RATE: errorRate,
  LATENCY_P95: latency,
  VOLUME_CHANGE: volumeChange,
  CRITICAL_FINDING: criticalFinding,
};
