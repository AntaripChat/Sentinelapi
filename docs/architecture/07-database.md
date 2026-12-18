# 7. Database design

PostgreSQL 17 with Prisma 7.10. Implemented in M2. The source of truth is `packages/database/prisma`; the copies below show the schema after M4 and the second migration. Planning tests are described in [risks 3.3](../product/03-mvp-scope-and-risks.md#33-what-was-tested-during-planning).

## 7.1 Design rules

- **IDs** are UUIDv7. They cannot be guessed in sequence, and they sort by time, which keeps indexes compact.
- **Times** are stored in UTC with time zone (`timestamptz`).
- **Tenant key.** Every tenant-owned table has `organizationId`, even when a parent already implies it. Row-level security can then check each row without joins.
- **Composite foreign keys.** A child references `(id, organizationId)` of its parent, so the two can never belong to different tenants.
- **Secrets** are stored as hashes. The one exception is the webhook signing secret: we need the original to sign with, so it is encrypted.

## 7.2 Tables added to your starting list

Your list had 18 entities. These 12 were added, each for a specific reason.

| Added | Why it is needed |
| --- | --- |
| `Session` | Refresh token rotation, reuse detection, "log out everywhere" |
| `VerificationToken` | Email verification and password reset, single use |
| `Endpoint` | One row per route: makes events small, and is the API inventory |
| `IngestionBatch` | Makes retried batches harmless |
| `MonitoredTarget` | Proof that the customer controls the host we check |
| `UptimeCheck` | Uptime cannot be calculated from traffic: no requests is not the same as down |
| `ApiSpec` | The uploaded OpenAPI document |
| `PostureSnapshot` | Configuration facts reported by the SDK |
| `NotificationChannel` | Email lists and webhooks shared by many rules |
| `AlertRuleChannel` | Connects rules to channels, with a tenant key |
| `NotificationPreference` | Per-person settings |
| `Report` | Report status and file |

## 7.3 Indexes

An index speeds up reads and slows down writes, so each one answers a known query. The busiest table, `MonitoringEvent`, has only three.

| Table | Index | Query it serves |
| --- | --- | --- |
| `MonitoringEvent` | `(occurredAt, id)` primary key | Required by partitioning; time-ordered paging |
| `MonitoringEvent` | `(environmentId, occurredAt)` | Detection windows, recent events |
| `MonitoringEvent` | `(endpointId, occurredAt)` | Recent events for one endpoint |
| `EndpointMetric` | `(endpointId, granularity, bucketStart)` primary key | Endpoint charts, and adding to a bucket |
| `EndpointMetric` | `(environmentId, granularity, bucketStart)` | Project charts |
| `SecurityFinding` | `(environmentId, fingerprint)` unique | The same problem updates one row |
| `SecurityFinding` | `(environmentId, status, severity)` | The findings list |
| `Alert` | `(organizationId, status, triggeredAt)` | The alerts page |
| `Alert` | `dedupeKey` unique where not resolved | At most one live alert per rule and group |
| `APIKey` | `prefix` unique | Key lookup on ingestion |
| `Notification` | `(status, createdAt)` | The sweeper that re-queues pending deliveries |

In a multi-column index, columns tested with `=` go first and the time range goes last. PostgreSQL can then jump to one environment and read a continuous stretch of time.

## 7.4 Data growth, retention and aggregation

Measured on synthetic data: **325 bytes per raw event** and **529 bytes per metric row**, indexes included.

| Average traffic | Events per day | Raw data per day | Kept for 7 days |
| --- | --- | --- | --- |
| 1 request/s | 86,400 | 28 MB | 0.2 GB |
| 10 requests/s | 864,000 | 281 MB | 2 GB |
| 100 requests/s | 8.64 million | 2.8 GB | 20 GB |
| 1,000 requests/s | 86.4 million | 28 GB | 197 GB |

Metric rows depend on the number of endpoints, **not on traffic**. An environment with 50 endpoints that are busy every minute needs about 180 MB in total for all three levels below. That is why charts read metrics and never raw events.

| Data | Kept for | How it is removed |
| --- | --- | --- |
| Raw events | 7 days; an environment may choose 1 to 7 | Drop the whole daily partition. Shorter settings use small delete batches |
| Minute metrics | 3 days | Nightly delete in batches |
| Hour metrics | 90 days | Nightly delete |
| Day metrics | 13 months (allows comparison with last year) | Nightly delete |
| Uptime checks | 90 days | Nightly delete |
| Ingestion batch IDs | 2 days | Nightly delete |
| Resolved alerts and findings, notifications | 13 months | Nightly delete |
| AI analyses | 90 days | Nightly delete |
| Report files | 30 days | Nightly delete |
| Audit log | 13 months | System role only |
| Deleted organizations and projects | 30 days, then erased | Purge job |

**Why partition only raw events?** Deleting millions of rows is slow and leaves dead space to clean up. Dropping a partition is nearly instant; a day of 1 million rows took 26 ms in our test. An ordinary table cannot be converted to a partitioned one later, so this is worth doing from the start. The other tables do not need it yet.

**How rollups stay correct**

1. The batch job adds to minute rows as events are written.
2. Hour rows are **recalculated** from minute rows, and day rows from hour rows. They are replaced, not added to, so running the job twice is harmless.
3. Events older than 24 hours, or more than 5 minutes in the future, are rejected. Minute rows live for 3 days, so a late batch can always still be rolled up.
4. Workers update rows in a fixed order, which prevents deadlocks.

**Why raw events have no foreign keys.** Each foreign key means an extra lookup on every insert into the busiest table. The worker has already resolved the endpoint inside the same transaction. Partitions expire in days, so leftover references cannot build up. Deleting a project removes its raw events explicitly.

## 7.5 Tenant isolation

Three database roles:

| Role | Used by | Row-level security |
| --- | --- | --- |
| `sentinel_owner` | Migrations only | Applies (forced) |
| `sentinel_app` | `api`, `ingest` and tenant jobs | **Always applies** |
| `sentinel_system` | A short, reviewed list of functions | Bypassed |

`sentinel_system` is needed where the tenant is not known yet, or the work spans tenants: API key lookup, membership lookup, invitation acceptance, schedulers, retention and Super Admin statistics. All of it lives in one file, `packages/database/src/system.ts`, and a lint rule blocks importing the system client anywhere else.

`User`, `Session` and `VerificationToken` belong to people, not tenants, so they have no tenant policy. Only the auth module may query them.

The tenant is set **for one transaction only**, so a pooled connection cannot carry it into the next request:

```sql
SELECT set_config('app.org_id', $1, true);  -- true = this transaction only
```

## 7.6 Soft deletion

| Table | Behaviour |
| --- | --- |
| `Organization`, `Project` | `deletedAt` is set, API keys stop at once, data is erased after 30 days. The name can be reused immediately |
| `AlertRule`, `NotificationChannel` | `deletedAt` is set so old alerts still make sense. Channel configuration and secrets are wiped immediately |
| `User` | `deletedAt` is set, personal fields are overwritten, sessions revoked. Blocked while the user still owns an organization |
| `APIKey` | `revokedAt` is set; the row stays for the audit trail |
| Everything else | Really deleted by retention |

Soft deletion is used only where there is a reason. Adding it everywhere means every query must remember to filter it.

## 7.7 SQL that Prisma cannot express

Prisma generates the main migration. In it, the `MonitoringEvent` table gets `PARTITION BY RANGE ("occurredAt")` by hand. This second migration adds the rest. A third one lets the app role add account events, such as a failed login, that belong to no organization. M4 adds a lock around partition creation, because two workers starting together could collide, and default alert rules for existing projects.

```sql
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
```

Notes:

- The partition functions run with the owner's rights but can only be called by `sentinel_system`. The app role never gets permission to change tables.
- **Data changes in a migration must lift forced row-level security** for each table they touch (`ALTER TABLE ... NO FORCE ROW LEVEL SECURITY`) and force it again at the end. Otherwise the owner sees no rows, and the change silently does nothing. This happened once, in the M4 migration that added default alert rules; the M5 migration repairs it, and a test now fails on any data change without the lift.
- A daily job creates partitions seven days ahead. An operator alert fires if tomorrow's partition is missing.
- Inside a tenant, `packages/database/src/tenant-filter.ts` adds the organization to every query as well. It reads the column list from the generated schema, so new tables are covered automatically.
- A test lists every table with an `organizationId` column and fails if one has no policy, so a table added later cannot be forgotten.
- The three roles are created once per server by `infrastructure/docker/postgres/init-roles.sh`, which reads passwords from the environment.

## 7.8 Prisma schema

Validated with `prisma validate` on version 7.10.1. Prisma 7 reads the connection URL from `prisma.config.ts`, which is why it is not shown here.

```prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated"
}

// Prisma 7 reads the connection URL from prisma.config.ts, not from this file.
datasource db {
  provider = "postgresql"
}

// ───────────── Enums ─────────────

enum PlatformRole {
  USER
  SUPER_ADMIN
}

enum OrgRole {
  OWNER
  ADMIN
  DEVELOPER
  VIEWER
}

enum TokenPurpose {
  EMAIL_VERIFICATION
  PASSWORD_RESET
}

enum EnvironmentType {
  DEVELOPMENT
  STAGING
  PRODUCTION
}

enum ErrorCategory {
  NONE
  VALIDATION
  AUTHENTICATION
  AUTHORIZATION
  NOT_FOUND
  RATE_LIMITED
  CLIENT_OTHER
  SERVER
  TIMEOUT
  ABORTED
}

enum MetricGranularity {
  MINUTE
  HOUR
  DAY
}

enum VerificationMethod {
  DNS_TXT
  WELL_KNOWN_FILE
}

enum ScanTrigger {
  MANUAL
  SCHEDULED
  SPEC_UPLOADED
  POSTURE_CHANGED
}

enum JobStatus {
  QUEUED
  RUNNING
  COMPLETED
  FAILED
}

enum EvidenceSource {
  SDK_POSTURE
  TELEMETRY
  OPENAPI_SPEC
  SAFE_HTTP_CHECK
}

enum Severity {
  CRITICAL
  HIGH
  MEDIUM
  LOW
  INFORMATIONAL
}

enum FindingStatus {
  OPEN
  ACKNOWLEDGED
  FIXED
  ACCEPTED_RISK
  FALSE_POSITIVE
}

enum AlertCategory {
  HEALTH
  SECURITY
  THREAT
  ABUSE
}

enum AlertRuleType {
  DOWNTIME
  ERROR_RATE
  LATENCY_P95
  VOLUME_CHANGE
  CRITICAL_FINDING
  HIGH_VOLUME
  AUTH_FAILURES
  CLIENT_ERROR_SPIKE
  SERVER_ERROR_SPIKE
  LATENCY_JUMP
  SENSITIVE_ENDPOINT_HITS
  SUSPICIOUS_PATHS
  RATE_THRESHOLD
}

enum AlertGroupBy {
  ENVIRONMENT
  ENDPOINT
  CLIENT
  CONSUMER
}

enum AlertStatus {
  OPEN
  ACKNOWLEDGED
  RESOLVED
}

enum ChannelType {
  IN_APP
  EMAIL
  WEBHOOK
}

enum DeliveryStatus {
  PENDING
  SENT
  FAILED
  SUPPRESSED
}

enum AnalysisKind {
  EXPLAIN_FINDING
  ANALYZE_PROJECT
  ASK
}

enum ReportType {
  HEALTH
  SECURITY_ASSESSMENT
  PERFORMANCE
  VULNERABILITY_SUMMARY
  MONTHLY
}

enum ReportFormat {
  PDF
  CSV
}

enum PlanTier {
  FREE
  PRO
  TEAM
}

enum UsageMetric {
  EVENTS_INGESTED
  AI_TOKENS
  SECURITY_SCANS
  REPORTS
}

// ───────────── Identity (not tenant-owned) ─────────────

model User {
  id              String       @id @default(uuid(7)) @db.Uuid
  email           String       @unique @db.VarChar(254) // stored lower-cased and trimmed
  passwordHash    String // Argon2id PHC string
  name            String       @db.VarChar(120)
  platformRole    PlatformRole @default(USER)
  emailVerifiedAt DateTime?    @db.Timestamptz(3)
  createdAt       DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt       DateTime     @updatedAt @db.Timestamptz(3)
  deletedAt       DateTime?    @db.Timestamptz(3)

  sessions                Session[]
  verificationTokens      VerificationToken[]
  memberships             OrganizationMember[]
  invitationsSent         Invitation[]
  notifications           Notification[]
  notificationPreferences NotificationPreference[]
}

model Session {
  id                String    @id @default(uuid(7)) @db.Uuid
  userId            String    @db.Uuid
  refreshTokenHash  Bytes     @unique // SHA-256 of the current 256-bit token
  previousTokenHash Bytes?    @unique // detects replay of a rotated token
  rotatedAt         DateTime? @db.Timestamptz(3)
  userAgent         String?   @db.VarChar(300)
  ipMasked          String?   @db.VarChar(45)
  expiresAt         DateTime  @db.Timestamptz(3)
  revokedAt         DateTime? @db.Timestamptz(3)
  createdAt         DateTime  @default(now()) @db.Timestamptz(3)
  lastUsedAt        DateTime  @default(now()) @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, revokedAt])
  @@index([expiresAt])
}

model VerificationToken {
  id        String       @id @default(uuid(7)) @db.Uuid
  userId    String       @db.Uuid
  purpose   TokenPurpose
  tokenHash Bytes        @unique
  expiresAt DateTime     @db.Timestamptz(3)
  usedAt    DateTime?    @db.Timestamptz(3)
  createdAt DateTime     @default(now()) @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, purpose])
  @@index([expiresAt])
}

// ───────────── Tenancy ─────────────

model Organization {
  id        String    @id @default(uuid(7)) @db.Uuid
  name      String    @db.VarChar(120)
  slug      String    @db.VarChar(60) // unique among live rows: partial index in SQL
  aiEnabled Boolean   @default(false) // AI is opt-in per organization
  createdAt DateTime  @default(now()) @db.Timestamptz(3)
  updatedAt DateTime  @updatedAt @db.Timestamptz(3)
  deletedAt DateTime? @db.Timestamptz(3)

  members                 OrganizationMember[]
  invitations             Invitation[]
  projects                Project[]
  notificationChannels    NotificationChannel[]
  notificationPreferences NotificationPreference[]
  notifications           Notification[]
  auditLogs               AuditLog[]
  subscription            Subscription?
  usageRecords            UsageRecord[]
}

model OrganizationMember {
  id             String   @id @default(uuid(7)) @db.Uuid
  organizationId String   @db.Uuid
  userId         String   @db.Uuid
  role           OrgRole
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  updatedAt      DateTime @updatedAt @db.Timestamptz(3)

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  user         User         @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([organizationId, userId])
  @@index([userId])
}

model Invitation {
  id             String    @id @default(uuid(7)) @db.Uuid
  organizationId String    @db.Uuid
  email          String    @db.VarChar(254)
  role           OrgRole
  tokenHash      Bytes     @unique
  invitedById    String    @db.Uuid
  expiresAt      DateTime  @db.Timestamptz(3)
  acceptedAt     DateTime? @db.Timestamptz(3)
  revokedAt      DateTime? @db.Timestamptz(3)
  createdAt      DateTime  @default(now()) @db.Timestamptz(3)

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  invitedBy    User         @relation(fields: [invitedById], references: [id], onDelete: Restrict)

  @@index([organizationId, email])
}

model Project {
  id                   String    @id @default(uuid(7)) @db.Uuid
  organizationId       String    @db.Uuid
  name                 String    @db.VarChar(120)
  slug                 String    @db.VarChar(60) // unique per organization among live rows
  description          String?   @db.VarChar(500)
  monthlyReportEnabled Boolean   @default(false)
  createdAt            DateTime  @default(now()) @db.Timestamptz(3)
  updatedAt            DateTime  @updatedAt @db.Timestamptz(3)
  deletedAt            DateTime? @db.Timestamptz(3)

  organization Organization  @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  environments Environment[]
  alertRules   AlertRule[]
  aiAnalyses   AIAnalysis[]
  reports      Report[]

  @@unique([id, organizationId]) // target of composite foreign keys
  @@index([organizationId, createdAt])
}

model Environment {
  id                String          @id @default(uuid(7)) @db.Uuid
  organizationId    String          @db.Uuid
  projectId         String          @db.Uuid
  type              EnvironmentType
  monitoringEnabled Boolean         @default(true)
  rawRetentionDays  Int             @default(7) @db.SmallInt // 1..7, may only shorten the platform maximum
  scanSchedule      String          @default("daily") @db.VarChar(60) // "daily" or "off"
  securityScore     Int?            @db.SmallInt // null = not assessed yet
  scoreVersion      Int?            @db.SmallInt
  lastSeenAt        DateTime?       @db.Timestamptz(3) // last SDK batch or heartbeat
  createdAt         DateTime        @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime        @updatedAt @db.Timestamptz(3)

  project          Project           @relation(fields: [projectId, organizationId], references: [id, organizationId], onDelete: Cascade)
  apiKeys          APIKey[]
  endpoints        Endpoint[]
  ingestionBatches IngestionBatch[]
  monitoredTarget  MonitoredTarget?
  apiSpecs         ApiSpec[]
  postureSnapshots PostureSnapshot[]
  securityScans    SecurityScan[]
  securityFindings SecurityFinding[]
  alerts           Alert[]

  @@unique([projectId, type])
  @@unique([id, organizationId])
}

model APIKey {
  id             String    @id @default(uuid(7)) @db.Uuid
  organizationId String    @db.Uuid
  environmentId  String    @db.Uuid
  name           String    @db.VarChar(80)
  prefix         String    @unique @db.VarChar(24) // shown in the UI, e.g. "snt_prod_8f3kq2ab"
  secretHash     Bytes // SHA-256 of the full key
  createdById    String    @db.Uuid
  lastUsedAt     DateTime? @db.Timestamptz(3)
  expiresAt      DateTime? @db.Timestamptz(3)
  revokedAt      DateTime? @db.Timestamptz(3)
  createdAt      DateTime  @default(now()) @db.Timestamptz(3)

  environment Environment @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@index([environmentId, revokedAt])
}

// ───────────── Monitoring ─────────────

model Endpoint {
  id             String   @id @default(uuid(7)) @db.Uuid
  organizationId String   @db.Uuid
  environmentId  String   @db.Uuid
  method         String   @db.VarChar(10)
  route          String   @db.VarChar(300) // normalized pattern, e.g. "/users/:id"
  isSensitive    Boolean  @default(false)
  declaredInSdk  Boolean  @default(false) // seen in the SDK route table
  declaredInSpec Boolean  @default(false) // present in the uploaded OpenAPI document
  hasInputSchema Boolean?
  firstSeenAt    DateTime @default(now()) @db.Timestamptz(3)
  lastSeenAt     DateTime @default(now()) @db.Timestamptz(3)

  environment Environment       @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)
  metrics     EndpointMetric[]
  findings    SecurityFinding[]

  @@unique([environmentId, method, route])
  @@unique([id, organizationId])
}

// One row per accepted SDK batch. Makes retried batches harmless.
model IngestionBatch {
  environmentId  String   @db.Uuid
  batchId        String   @db.Uuid
  organizationId String   @db.Uuid
  eventCount     Int
  droppedBySdk   Int      @default(0)
  processedAt    DateTime @default(now()) @db.Timestamptz(3)

  environment Environment @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@id([environmentId, batchId])
  @@index([processedAt])
}

// Physically PARTITION BY RANGE ("occurredAt"), one partition per UTC day.
// No foreign keys on purpose: see "Why raw events have no foreign keys".
model MonitoringEvent {
  id             String        @default(uuid(7)) @db.Uuid
  occurredAt     DateTime      @db.Timestamptz(3)
  organizationId String        @db.Uuid
  environmentId  String        @db.Uuid
  endpointId     String        @db.Uuid
  statusCode     Int           @db.SmallInt
  durationMs     Float         @db.Real
  errorCategory  ErrorCategory @default(NONE)
  correlationId  String?       @db.VarChar(64)
  clientHash     Bytes? // keyed hash of the client IP; only if the customer opts in
  clientIpMasked String?       @db.VarChar(45) // e.g. "203.0.113.0/24"
  consumerHash   Bytes? // keyed hash of a customer-supplied consumer ID
  probeLabel     String?       @db.VarChar(32) // e.g. "dotenv", classified inside the SDK

  @@id([occurredAt, id])
  @@index([environmentId, occurredAt])
  @@index([endpointId, occurredAt])
}

model EndpointMetric {
  organizationId   String            @db.Uuid
  environmentId    String            @db.Uuid
  endpointId       String            @db.Uuid
  granularity      MetricGranularity
  bucketStart      DateTime          @db.Timestamptz(3)
  requestCount     Int
  count2xx         Int               @default(0)
  count3xx         Int               @default(0)
  count4xx         Int               @default(0)
  count5xx         Int               @default(0)
  abortedCount     Int               @default(0)
  authFailureCount Int               @default(0) // 401 + 403
  rateLimitedCount Int               @default(0) // 429
  durationSumMs    Float
  durationMaxMs    Float             @db.Real
  latencyBuckets   Int[] // fixed 48-bucket histogram; buckets add up across rows

  endpoint Endpoint @relation(fields: [endpointId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@id([endpointId, granularity, bucketStart])
  @@index([environmentId, granularity, bucketStart])
  @@index([granularity, bucketStart]) // retention sweeps
}

// A base URL the organization has proven it controls. The only thing we may send requests to.
model MonitoredTarget {
  id                   String              @id @default(uuid(7)) @db.Uuid
  organizationId       String              @db.Uuid
  environmentId        String              @db.Uuid
  baseUrl              String              @db.VarChar(500)
  healthPath           String              @default("/health") @db.VarChar(200)
  checkIntervalSeconds Int                 @default(60)
  uptimeEnabled        Boolean             @default(false)
  safeChecksEnabled    Boolean             @default(true)
  verificationToken    String              @db.VarChar(64)
  verificationMethod   VerificationMethod?
  verifiedAt           DateTime?           @db.Timestamptz(3)
  authorizedById       String?             @db.Uuid // who confirmed the right to test this host
  createdAt            DateTime            @default(now()) @db.Timestamptz(3)
  updatedAt            DateTime            @updatedAt @db.Timestamptz(3)

  environment  Environment   @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)
  uptimeChecks UptimeCheck[]

  @@unique([id, organizationId])
  @@unique([environmentId, organizationId]) // one target per environment
}

model UptimeCheck {
  targetId       String   @db.Uuid
  checkedAt      DateTime @db.Timestamptz(3)
  organizationId String   @db.Uuid
  isUp           Boolean
  statusCode     Int?     @db.SmallInt
  latencyMs      Int?
  failureReason  String?  @db.VarChar(60) // e.g. "timeout", "dns", "tls", "status"

  target MonitoredTarget @relation(fields: [targetId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@id([targetId, checkedAt])
  @@index([checkedAt])
}

// ───────────── Security engine ─────────────

model ApiSpec {
  id             String   @id @default(uuid(7)) @db.Uuid
  organizationId String   @db.Uuid
  environmentId  String   @db.Uuid
  contentHash    Bytes
  openapiVersion String   @db.VarChar(10)
  document       Json // example and default values are stripped before saving
  uploadedById   String   @db.Uuid
  createdAt      DateTime @default(now()) @db.Timestamptz(3)

  environment Environment @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@unique([environmentId, contentHash])
  @@index([environmentId, createdAt])
}

// What the SDK reports about configuration: route table, header names, cookie flags. No values that can hold secrets.
model PostureSnapshot {
  id             String   @id @default(uuid(7)) @db.Uuid
  organizationId String   @db.Uuid
  environmentId  String   @db.Uuid
  contentHash    Bytes
  data           Json
  firstSeenAt    DateTime @default(now()) @db.Timestamptz(3)
  lastSeenAt     DateTime @default(now()) @db.Timestamptz(3)

  environment Environment @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@unique([environmentId, contentHash])
  @@index([environmentId, lastSeenAt])
}

model SecurityScan {
  id             String           @id @default(uuid(7)) @db.Uuid
  organizationId String           @db.Uuid
  environmentId  String           @db.Uuid
  trigger        ScanTrigger
  status         JobStatus        @default(QUEUED)
  sources        EvidenceSource[]
  checksRun      Int              @default(0)
  checksSkipped  Json? // rule id -> why it could not run; shown as coverage in the UI
  score          Int?             @db.SmallInt
  engineVersion  String           @db.VarChar(20)
  errorCode      String?          @db.VarChar(60)
  requestedById  String?          @db.Uuid
  createdAt      DateTime         @default(now()) @db.Timestamptz(3)
  startedAt      DateTime?        @db.Timestamptz(3)
  completedAt    DateTime?        @db.Timestamptz(3)

  environment Environment       @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)
  findings    SecurityFinding[]

  @@unique([id, organizationId])
  @@index([environmentId, createdAt])
}

model SecurityFinding {
  id             String         @id @default(uuid(7)) @db.Uuid
  organizationId String         @db.Uuid
  environmentId  String         @db.Uuid
  lastScanId     String         @db.Uuid
  endpointId     String?        @db.Uuid
  ruleId         String         @db.VarChar(20) // e.g. "SEC-002"
  fingerprint    Bytes // SHA-256(ruleId + endpoint or config key): same problem, same row
  title          String         @db.VarChar(200)
  severity       Severity
  status         FindingStatus  @default(OPEN)
  source         EvidenceSource
  description    String
  impact         String // "why it matters"
  remediation    String
  affectedConfig String?        @db.VarChar(200) // used when the finding is not tied to an endpoint
  evidence       Json
  detectedAt     DateTime       @default(now()) @db.Timestamptz(3)
  lastSeenAt     DateTime       @default(now()) @db.Timestamptz(3)
  resolvedAt     DateTime?      @db.Timestamptz(3)
  statusNote     String?        @db.VarChar(500)
  updatedAt      DateTime       @updatedAt @db.Timestamptz(3)

  environment Environment  @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)
  lastScan    SecurityScan @relation(fields: [lastScanId, organizationId], references: [id, organizationId], onDelete: NoAction)
  endpoint    Endpoint?    @relation(fields: [endpointId, organizationId], references: [id, organizationId], onDelete: Cascade)
  aiAnalyses  AIAnalysis[]

  @@unique([environmentId, fingerprint])
  @@unique([id, organizationId])
  @@index([environmentId, status, severity])
  @@index([organizationId, status, detectedAt])
  @@index([lastScanId])
  @@index([endpointId])
}

// ───────────── Alerts and notifications ─────────────

model AlertRule {
  id              String        @id @default(uuid(7)) @db.Uuid
  organizationId  String        @db.Uuid
  projectId       String        @db.Uuid
  environmentId   String?       @db.Uuid // null = every environment of the project
  endpointId      String?       @db.Uuid // null = every endpoint
  name            String        @db.VarChar(120)
  category        AlertCategory
  type            AlertRuleType
  severity        Severity
  groupBy         AlertGroupBy  @default(ENVIRONMENT)
  threshold       Float
  windowSeconds   Int
  minSampleSize   Int           @default(20) // avoids "1 of 2 requests failed = 50% errors"
  cooldownSeconds Int           @default(900)
  enabled         Boolean       @default(true)
  createdById     String        @db.Uuid
  createdAt       DateTime      @default(now()) @db.Timestamptz(3)
  updatedAt       DateTime      @updatedAt @db.Timestamptz(3)
  deletedAt       DateTime?     @db.Timestamptz(3) // soft delete keeps alert history readable

  project  Project            @relation(fields: [projectId, organizationId], references: [id, organizationId], onDelete: Cascade)
  channels AlertRuleChannel[]
  alerts   Alert[]

  @@unique([id, organizationId])
  @@index([projectId, enabled])
}

model AlertRuleChannel {
  alertRuleId    String @db.Uuid
  channelId      String @db.Uuid
  organizationId String @db.Uuid

  alertRule AlertRule           @relation(fields: [alertRuleId, organizationId], references: [id, organizationId], onDelete: Cascade)
  channel   NotificationChannel @relation(fields: [channelId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@id([alertRuleId, channelId])
  @@index([channelId])
}

model Alert {
  id               String        @id @default(uuid(7)) @db.Uuid
  organizationId   String        @db.Uuid
  environmentId    String        @db.Uuid
  alertRuleId      String        @db.Uuid
  category         AlertCategory // copied from the rule so history survives rule edits
  severity         Severity
  status           AlertStatus   @default(OPEN)
  title            String        @db.VarChar(200)
  reason           String        @db.VarChar(1000) // plain-language "why this fired"
  evidence         Json // observed value, threshold, window, sample size, group
  dedupeKey        String        @db.VarChar(200) // rule + group; one live alert per key
  triggeredAt      DateTime      @default(now()) @db.Timestamptz(3)
  lastTriggeredAt  DateTime      @default(now()) @db.Timestamptz(3)
  acknowledgedAt   DateTime?     @db.Timestamptz(3)
  acknowledgedById String?       @db.Uuid
  recoveryCount    Int           @default(0) // checks in a row that looked normal again
  resolvedAt       DateTime?     @db.Timestamptz(3)
  resolvedById     String?       @db.Uuid // null with resolvedAt set = resolved automatically

  environment   Environment    @relation(fields: [environmentId, organizationId], references: [id, organizationId], onDelete: Cascade)
  alertRule     AlertRule      @relation(fields: [alertRuleId, organizationId], references: [id, organizationId], onDelete: NoAction)
  notifications Notification[]

  @@unique([id, organizationId])
  @@index([organizationId, status, triggeredAt])
  @@index([environmentId, category, triggeredAt])
  @@index([alertRuleId])
}

model NotificationChannel {
  id              String      @id @default(uuid(7)) @db.Uuid
  organizationId  String      @db.Uuid
  type            ChannelType
  name            String      @db.VarChar(80)
  config          Json // email recipients or webhook URL; never a secret
  encryptedSecret Bytes? // webhook signing secret, AES-256-GCM
  enabled         Boolean     @default(true)
  createdAt       DateTime    @default(now()) @db.Timestamptz(3)
  updatedAt       DateTime    @updatedAt @db.Timestamptz(3)
  deletedAt       DateTime?   @db.Timestamptz(3) // config and secret are wiped on delete

  organization  Organization       @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  alertRules    AlertRuleChannel[]
  notifications Notification[]

  @@unique([id, organizationId])
  @@index([organizationId])
}

model NotificationPreference {
  organizationId String        @db.Uuid
  userId         String        @db.Uuid
  category       AlertCategory
  inApp          Boolean       @default(true)
  email          Boolean       @default(true)
  minSeverity    Severity      @default(MEDIUM)

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  user         User         @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([organizationId, userId, category])
  @@index([userId])
}

// One row per recipient per channel. Doubles as the outbox for delivery jobs.
model Notification {
  id             String         @id @default(uuid(7)) @db.Uuid
  organizationId String         @db.Uuid
  alertId        String?        @db.Uuid
  channelId      String?        @db.Uuid // null for in-app and personal email
  userId         String?        @db.Uuid // null for shared channels such as webhooks
  type           ChannelType
  status         DeliveryStatus @default(PENDING)
  title          String         @db.VarChar(200)
  body           String         @db.VarChar(2000)
  attempts       Int            @default(0)
  lastErrorCode  String?        @db.VarChar(60)
  sentAt         DateTime?      @db.Timestamptz(3)
  readAt         DateTime?      @db.Timestamptz(3)
  createdAt      DateTime       @default(now()) @db.Timestamptz(3)

  organization Organization         @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  alert        Alert?               @relation(fields: [alertId, organizationId], references: [id, organizationId], onDelete: Cascade)
  channel      NotificationChannel? @relation(fields: [channelId, organizationId], references: [id, organizationId], onDelete: NoAction)
  user         User?                @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, organizationId, createdAt])
  @@index([status, createdAt])
  @@index([alertId])
  @@index([channelId])
}

// ───────────── AI, reports, platform ─────────────

model AIAnalysis {
  id             String       @id @default(uuid(7)) @db.Uuid
  organizationId String       @db.Uuid
  projectId      String       @db.Uuid
  findingId      String?      @db.Uuid
  requestedById  String       @db.Uuid
  kind           AnalysisKind
  status         JobStatus    @default(QUEUED)
  question       String?      @db.VarChar(1000)
  inputHash      Bytes // same evidence + same prompt version = reuse the stored answer
  sanitizedInput Json // exactly what was sent to the provider; visible to the user
  output         Json?
  provider       String       @db.VarChar(30)
  model          String       @db.VarChar(80)
  promptVersion  String       @db.VarChar(20)
  inputTokens    Int?
  outputTokens   Int?
  errorCode      String?      @db.VarChar(60)
  createdAt      DateTime     @default(now()) @db.Timestamptz(3)
  completedAt    DateTime?    @db.Timestamptz(3)

  project Project          @relation(fields: [projectId, organizationId], references: [id, organizationId], onDelete: Cascade)
  finding SecurityFinding? @relation(fields: [findingId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@index([projectId, createdAt])
  @@index([organizationId, inputHash])
  @@index([findingId])
}

model Report {
  id             String       @id @default(uuid(7)) @db.Uuid
  organizationId String       @db.Uuid
  projectId      String       @db.Uuid
  type           ReportType
  format         ReportFormat
  status         JobStatus    @default(QUEUED)
  periodStart    DateTime     @db.Timestamptz(3)
  periodEnd      DateTime     @db.Timestamptz(3)
  file           Bytes? // small files only (max 5 MB); moves to object storage if that stops being true
  fileSize       Int?
  errorCode      String?      @db.VarChar(60)
  requestedById  String?      @db.Uuid // null = generated by schedule
  createdAt      DateTime     @default(now()) @db.Timestamptz(3)
  completedAt    DateTime?    @db.Timestamptz(3)
  expiresAt      DateTime     @db.Timestamptz(3)

  project Project @relation(fields: [projectId, organizationId], references: [id, organizationId], onDelete: Cascade)

  @@index([projectId, createdAt])
  @@index([expiresAt])
}

// Append-only: the application role has INSERT and SELECT, not UPDATE or DELETE.
model AuditLog {
  id             String   @id @default(uuid(7)) @db.Uuid
  organizationId String?  @db.Uuid // null for account-level events such as a failed login
  actorUserId    String?  @db.Uuid // no foreign key: the log outlives the user
  action         String   @db.VarChar(80) // e.g. "api_key.revoked"
  targetType     String?  @db.VarChar(40)
  targetId       String?  @db.Uuid
  metadata       Json?
  ipMasked       String?  @db.VarChar(45)
  requestId      String?  @db.VarChar(64)
  createdAt      DateTime @default(now()) @db.Timestamptz(3)

  organization Organization? @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@index([organizationId, createdAt])
  @@index([actorUserId, createdAt])
}

model Subscription {
  id                 String   @id @default(uuid(7)) @db.Uuid
  organizationId     String   @unique @db.Uuid
  plan               PlanTier @default(FREE)
  monthlyEventLimit  Int
  monthlyTokenLimit  Int      @default(0)
  currentPeriodStart DateTime @db.Timestamptz(3)
  currentPeriodEnd   DateTime @db.Timestamptz(3)
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
}

model UsageRecord {
  organizationId String      @db.Uuid
  metric         UsageMetric
  day            DateTime    @db.Date
  quantity       BigInt      @default(0)

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@id([organizationId, metric, day])
}
```

**JSON columns** hold data whose shape varies by type, such as evidence. Each has a Zod schema in `packages/shared` and is validated on write. Nothing that needs filtering or sorting is hidden inside JSON.
