import type { TenantContext, TenantTransaction } from '@sentinelapi/database';

/** Starting points chosen by judgement. The migration "monitoring" lists the same values. */
const DEFAULT_RULES = [
  {
    name: 'Critical security finding',
    type: 'CRITICAL_FINDING',
    severity: 'CRITICAL',
    threshold: 1,
    windowSeconds: 300,
    minSampleSize: 1,
    enabled: true,
  },
  {
    name: 'API is down',
    type: 'DOWNTIME',
    severity: 'CRITICAL',
    threshold: 2,
    windowSeconds: 300,
    minSampleSize: 1,
    enabled: true,
  },
  {
    name: 'High error rate',
    type: 'ERROR_RATE',
    severity: 'HIGH',
    threshold: 0.05,
    windowSeconds: 300,
    minSampleSize: 20,
    enabled: true,
  },
  {
    name: 'Slow responses',
    type: 'LATENCY_P95',
    severity: 'MEDIUM',
    threshold: 1000,
    windowSeconds: 300,
    minSampleSize: 20,
    enabled: true,
  },
  {
    name: 'Traffic dropped',
    type: 'VOLUME_CHANGE',
    severity: 'MEDIUM',
    threshold: 0.3,
    windowSeconds: 3600,
    minSampleSize: 100,
    enabled: false,
  },
] as const;

export async function createDefaultRules(
  tx: TenantTransaction,
  context: TenantContext,
  projectId: string,
): Promise<void> {
  await tx.alertRule.createMany({
    data: DEFAULT_RULES.map((rule) => ({
      ...rule,
      category: rule.type === 'CRITICAL_FINDING' ? ('SECURITY' as const) : ('HEALTH' as const),
      projectId,
      organizationId: context.organizationId,
      createdById: context.userId,
    })),
  });
}
