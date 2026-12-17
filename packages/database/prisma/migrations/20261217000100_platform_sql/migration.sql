-- 1. Daily partitions live in their own schema, so Prisma never sees them as drift.
CREATE SCHEMA partitions;

CREATE FUNCTION create_event_partition(day date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS partitions.%I PARTITION OF public."MonitoringEvent" FOR VALUES FROM (%L) TO (%L)',
    'event_' || to_char(day, 'YYYYMMDD'),
    day::timestamp AT TIME ZONE 'UTC',
    (day + 1)::timestamp AT TIME ZONE 'UTC');
END $$;

CREATE FUNCTION drop_event_partition(day date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  EXECUTE format('DROP TABLE IF EXISTS partitions.%I', 'event_' || to_char(day, 'YYYYMMDD'));
END $$;

-- 2. Adds two latency histograms bucket by bucket.
CREATE FUNCTION add_buckets(a int[], b int[]) RETURNS int[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT array_agg(coalesce(x, 0) + coalesce(y, 0) ORDER BY i)
  FROM unnest(a, b) WITH ORDINALITY AS t(x, y, i)
$$;

-- 3. Uniqueness rules that only apply to live rows.
CREATE UNIQUE INDEX organization_slug_live ON "Organization" (slug) WHERE "deletedAt" IS NULL;
CREATE UNIQUE INDEX project_slug_live ON "Project" ("organizationId", slug) WHERE "deletedAt" IS NULL;
CREATE UNIQUE INDEX alert_one_live_per_key ON "Alert" ("dedupeKey") WHERE status <> 'RESOLVED';
CREATE UNIQUE INDEX member_one_owner ON "OrganizationMember" ("organizationId") WHERE role = 'OWNER';

-- 4. Tenant isolation enforced by the database.
CREATE FUNCTION current_org() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.org_id', true), '')::uuid
$$;

DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables i USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND c.column_name = 'organizationId' AND i.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("organizationId" = current_org()) WITH CHECK ("organizationId" = current_org())', t);
  END LOOP;
END $$;
ALTER TABLE "Organization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Organization" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Organization" USING (id = current_org()) WITH CHECK (id = current_org());

-- 5. Least-privilege rights. The roles themselves are created once per server, outside migrations.
GRANT USAGE ON SCHEMA public TO sentinel_app, sentinel_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sentinel_app, sentinel_system;
-- Tables added by later migrations get the same rights automatically.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sentinel_app, sentinel_system;
REVOKE UPDATE, DELETE ON "AuditLog" FROM sentinel_app;
DO $$
BEGIN
  -- Absent when Prisma replays migrations in its shadow database.
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON public._prisma_migrations FROM sentinel_app, sentinel_system;
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION create_event_partition(date), drop_event_partition(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_event_partition(date), drop_event_partition(date) TO sentinel_system;
