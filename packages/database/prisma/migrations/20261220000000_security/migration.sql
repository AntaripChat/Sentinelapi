-- Data changes in migrations: row-level security is forced, so even the table owner would see no
-- rows. It is lifted for the tables changed here, and forced again at the end of the migration.
ALTER TABLE "Environment" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "Project" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "OrganizationMember" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "AlertRule" NO FORCE ROW LEVEL SECURITY;

-- Scans run every day unless switched off.
UPDATE "Environment" SET "scanSchedule" = 'daily' WHERE "scanSchedule" IS NULL;
ALTER TABLE "Environment" ALTER COLUMN "scanSchedule" SET DEFAULT 'daily',
  ALTER COLUMN "scanSchedule" SET NOT NULL;
ALTER TABLE "MonitoredTarget" ALTER COLUMN "safeChecksEnabled" SET DEFAULT true;

-- Existing projects get the default rules that new projects get. This also repairs the
-- "monitoring" migration, whose copy of this step could not see any project.
INSERT INTO "AlertRule" (id, "organizationId", "projectId", name, category, type, severity, threshold,
                         "windowSeconds", "minSampleSize", enabled, "createdById", "updatedAt")
SELECT gen_random_uuid(), p."organizationId", p.id, r.name, r.category::"AlertCategory",
       r.type::"AlertRuleType", r.severity::"Severity", r.threshold, r.window_seconds, r.min_sample,
       r.enabled, m."userId", now()
FROM "Project" p
JOIN "OrganizationMember" m ON m."organizationId" = p."organizationId" AND m.role = 'OWNER'
CROSS JOIN (VALUES
  ('Critical security finding', 'SECURITY', 'CRITICAL_FINDING', 'CRITICAL', 1, 300, 1, true),
  ('API is down', 'HEALTH', 'DOWNTIME', 'CRITICAL', 2, 300, 1, true),
  ('High error rate', 'HEALTH', 'ERROR_RATE', 'HIGH', 0.05, 300, 20, true),
  ('Slow responses', 'HEALTH', 'LATENCY_P95', 'MEDIUM', 1000, 300, 20, true),
  ('Traffic dropped', 'HEALTH', 'VOLUME_CHANGE', 'MEDIUM', 0.3, 3600, 100, false)
) AS r(name, category, type, severity, threshold, window_seconds, min_sample, enabled)
WHERE NOT EXISTS (
  SELECT 1 FROM "AlertRule" existing WHERE existing."projectId" = p.id AND existing.type = r.type::"AlertRuleType");

-- Lists the open findings of an environment, most severe first.
CREATE INDEX "SecurityFinding_environment_live_idx" ON "SecurityFinding" ("environmentId", severity)
  WHERE status IN ('OPEN', 'ACKNOWLEDGED');

ALTER TABLE "Environment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Project" FORCE ROW LEVEL SECURITY;
ALTER TABLE "OrganizationMember" FORCE ROW LEVEL SECURITY;
ALTER TABLE "AlertRule" FORCE ROW LEVEL SECURITY;
