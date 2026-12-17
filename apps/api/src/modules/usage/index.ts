import type { TenantTransaction, UsageMetric } from '@sentinelapi/database';

/** Adds to today's total. Call it last: every batch of an organization updates the same row. */
export async function recordUsage(
  tx: TenantTransaction,
  organizationId: string,
  metric: UsageMetric,
  quantity: number,
  day: Date,
): Promise<void> {
  if (quantity === 0) return;
  await tx.$executeRaw`
    INSERT INTO "UsageRecord" ("organizationId", metric, day, quantity)
    VALUES (${organizationId}::uuid, ${metric}::"UsageMetric", ${day.toISOString().slice(0, 10)}::date, ${quantity})
    ON CONFLICT ("organizationId", metric, day)
    DO UPDATE SET quantity = "UsageRecord".quantity + excluded.quantity`;
}
