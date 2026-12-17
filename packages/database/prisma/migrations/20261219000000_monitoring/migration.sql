-- AlterTable
ALTER TABLE "Alert" ADD COLUMN "recoveryCount" INTEGER NOT NULL DEFAULT 0;

-- Projects created before this release get the same default rules as new ones.
INSERT INTO "AlertRule" (id, "organizationId", "projectId", name, category, type, severity, threshold,
                         "windowSeconds", "minSampleSize", enabled, "createdById", "updatedAt")
SELECT gen_random_uuid(), p."organizationId", p.id, r.name, 'HEALTH', r.type::"AlertRuleType",
       r.severity::"Severity", r.threshold, r.window_seconds, r.min_sample, r.enabled, m."userId", now()
FROM "Project" p
JOIN "OrganizationMember" m ON m."organizationId" = p."organizationId" AND m.role = 'OWNER'
CROSS JOIN (VALUES
  ('API is down', 'DOWNTIME', 'CRITICAL', 2, 300, 1, true),
  ('High error rate', 'ERROR_RATE', 'HIGH', 0.05, 300, 20, true),
  ('Slow responses', 'LATENCY_P95', 'MEDIUM', 1000, 300, 20, true),
  ('Traffic dropped', 'VOLUME_CHANGE', 'MEDIUM', 0.3, 3600, 100, false)
) AS r(name, type, severity, threshold, window_seconds, min_sample, enabled);
