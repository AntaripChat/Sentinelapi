-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "PlatformRole" AS ENUM ('USER', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "OrgRole" AS ENUM ('OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER');

-- CreateEnum
CREATE TYPE "TokenPurpose" AS ENUM ('EMAIL_VERIFICATION', 'PASSWORD_RESET');

-- CreateEnum
CREATE TYPE "EnvironmentType" AS ENUM ('DEVELOPMENT', 'STAGING', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "ErrorCategory" AS ENUM ('NONE', 'VALIDATION', 'AUTHENTICATION', 'AUTHORIZATION', 'NOT_FOUND', 'RATE_LIMITED', 'CLIENT_OTHER', 'SERVER', 'TIMEOUT', 'ABORTED');

-- CreateEnum
CREATE TYPE "MetricGranularity" AS ENUM ('MINUTE', 'HOUR', 'DAY');

-- CreateEnum
CREATE TYPE "VerificationMethod" AS ENUM ('DNS_TXT', 'WELL_KNOWN_FILE');

-- CreateEnum
CREATE TYPE "ScanTrigger" AS ENUM ('MANUAL', 'SCHEDULED', 'SPEC_UPLOADED', 'POSTURE_CHANGED');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "EvidenceSource" AS ENUM ('SDK_POSTURE', 'TELEMETRY', 'OPENAPI_SPEC', 'SAFE_HTTP_CHECK');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL');

-- CreateEnum
CREATE TYPE "FindingStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'FIXED', 'ACCEPTED_RISK', 'FALSE_POSITIVE');

-- CreateEnum
CREATE TYPE "AlertCategory" AS ENUM ('HEALTH', 'SECURITY', 'THREAT', 'ABUSE');

-- CreateEnum
CREATE TYPE "AlertRuleType" AS ENUM ('DOWNTIME', 'ERROR_RATE', 'LATENCY_P95', 'VOLUME_CHANGE', 'CRITICAL_FINDING', 'HIGH_VOLUME', 'AUTH_FAILURES', 'CLIENT_ERROR_SPIKE', 'SERVER_ERROR_SPIKE', 'LATENCY_JUMP', 'SENSITIVE_ENDPOINT_HITS', 'SUSPICIOUS_PATHS', 'RATE_THRESHOLD');

-- CreateEnum
CREATE TYPE "AlertGroupBy" AS ENUM ('ENVIRONMENT', 'ENDPOINT', 'CLIENT', 'CONSUMER');

-- CreateEnum
CREATE TYPE "AlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ChannelType" AS ENUM ('IN_APP', 'EMAIL', 'WEBHOOK');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SUPPRESSED');

-- CreateEnum
CREATE TYPE "AnalysisKind" AS ENUM ('EXPLAIN_FINDING', 'ANALYZE_PROJECT', 'ASK');

-- CreateEnum
CREATE TYPE "ReportType" AS ENUM ('HEALTH', 'SECURITY_ASSESSMENT', 'PERFORMANCE', 'VULNERABILITY_SUMMARY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "ReportFormat" AS ENUM ('PDF', 'CSV');

-- CreateEnum
CREATE TYPE "PlanTier" AS ENUM ('FREE', 'PRO', 'TEAM');

-- CreateEnum
CREATE TYPE "UsageMetric" AS ENUM ('EVENTS_INGESTED', 'AI_TOKENS', 'SECURITY_SCANS', 'REPORTS');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "platformRole" "PlatformRole" NOT NULL DEFAULT 'USER',
    "emailVerifiedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "refreshTokenHash" BYTEA NOT NULL,
    "previousTokenHash" BYTEA,
    "rotatedAt" TIMESTAMPTZ(3),
    "userAgent" VARCHAR(300),
    "ipMasked" VARCHAR(45),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "purpose" "TokenPurpose" NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerificationToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Organization" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(60) NOT NULL,
    "aiEnabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrganizationMember" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "OrgRole" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrganizationMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invitation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "role" "OrgRole" NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "invitedById" UUID NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(60) NOT NULL,
    "description" VARCHAR(500),
    "monthlyReportEnabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Environment" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "type" "EnvironmentType" NOT NULL,
    "monitoringEnabled" BOOLEAN NOT NULL DEFAULT true,
    "rawRetentionDays" SMALLINT NOT NULL DEFAULT 7,
    "scanSchedule" VARCHAR(60),
    "securityScore" SMALLINT,
    "scoreVersion" SMALLINT,
    "lastSeenAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Environment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "APIKey" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "prefix" VARCHAR(24) NOT NULL,
    "secretHash" BYTEA NOT NULL,
    "createdById" UUID NOT NULL,
    "lastUsedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "APIKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Endpoint" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "method" VARCHAR(10) NOT NULL,
    "route" VARCHAR(300) NOT NULL,
    "isSensitive" BOOLEAN NOT NULL DEFAULT false,
    "declaredInSdk" BOOLEAN NOT NULL DEFAULT false,
    "declaredInSpec" BOOLEAN NOT NULL DEFAULT false,
    "hasInputSchema" BOOLEAN,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Endpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestionBatch" (
    "environmentId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "eventCount" INTEGER NOT NULL,
    "droppedBySdk" INTEGER NOT NULL DEFAULT 0,
    "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IngestionBatch_pkey" PRIMARY KEY ("environmentId","batchId")
);

-- CreateTable
CREATE TABLE "MonitoringEvent" (
    "id" UUID NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "endpointId" UUID NOT NULL,
    "statusCode" SMALLINT NOT NULL,
    "durationMs" REAL NOT NULL,
    "errorCategory" "ErrorCategory" NOT NULL DEFAULT 'NONE',
    "correlationId" VARCHAR(64),
    "clientHash" BYTEA,
    "clientIpMasked" VARCHAR(45),
    "consumerHash" BYTEA,
    "probeLabel" VARCHAR(32),

    CONSTRAINT "MonitoringEvent_pkey" PRIMARY KEY ("occurredAt","id")
) PARTITION BY RANGE ("occurredAt"); -- edited by hand: Prisma cannot express partitioning

-- CreateTable
CREATE TABLE "EndpointMetric" (
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "endpointId" UUID NOT NULL,
    "granularity" "MetricGranularity" NOT NULL,
    "bucketStart" TIMESTAMPTZ(3) NOT NULL,
    "requestCount" INTEGER NOT NULL,
    "count2xx" INTEGER NOT NULL DEFAULT 0,
    "count3xx" INTEGER NOT NULL DEFAULT 0,
    "count4xx" INTEGER NOT NULL DEFAULT 0,
    "count5xx" INTEGER NOT NULL DEFAULT 0,
    "abortedCount" INTEGER NOT NULL DEFAULT 0,
    "authFailureCount" INTEGER NOT NULL DEFAULT 0,
    "rateLimitedCount" INTEGER NOT NULL DEFAULT 0,
    "durationSumMs" DOUBLE PRECISION NOT NULL,
    "durationMaxMs" REAL NOT NULL,
    "latencyBuckets" INTEGER[],

    CONSTRAINT "EndpointMetric_pkey" PRIMARY KEY ("endpointId","granularity","bucketStart")
);

-- CreateTable
CREATE TABLE "MonitoredTarget" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "baseUrl" VARCHAR(500) NOT NULL,
    "healthPath" VARCHAR(200) NOT NULL DEFAULT '/health',
    "checkIntervalSeconds" INTEGER NOT NULL DEFAULT 60,
    "uptimeEnabled" BOOLEAN NOT NULL DEFAULT false,
    "safeChecksEnabled" BOOLEAN NOT NULL DEFAULT false,
    "verificationToken" VARCHAR(64) NOT NULL,
    "verificationMethod" "VerificationMethod",
    "verifiedAt" TIMESTAMPTZ(3),
    "authorizedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MonitoredTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UptimeCheck" (
    "targetId" UUID NOT NULL,
    "checkedAt" TIMESTAMPTZ(3) NOT NULL,
    "organizationId" UUID NOT NULL,
    "isUp" BOOLEAN NOT NULL,
    "statusCode" SMALLINT,
    "latencyMs" INTEGER,
    "failureReason" VARCHAR(60),

    CONSTRAINT "UptimeCheck_pkey" PRIMARY KEY ("targetId","checkedAt")
);

-- CreateTable
CREATE TABLE "ApiSpec" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "contentHash" BYTEA NOT NULL,
    "openapiVersion" VARCHAR(10) NOT NULL,
    "document" JSONB NOT NULL,
    "uploadedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiSpec_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostureSnapshot" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "contentHash" BYTEA NOT NULL,
    "data" JSONB NOT NULL,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostureSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityScan" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "trigger" "ScanTrigger" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "sources" "EvidenceSource"[],
    "checksRun" INTEGER NOT NULL DEFAULT 0,
    "checksSkipped" JSONB,
    "score" SMALLINT,
    "engineVersion" VARCHAR(20) NOT NULL,
    "errorCode" VARCHAR(60),
    "requestedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "SecurityScan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityFinding" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "lastScanId" UUID NOT NULL,
    "endpointId" UUID,
    "ruleId" VARCHAR(20) NOT NULL,
    "fingerprint" BYTEA NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "severity" "Severity" NOT NULL,
    "status" "FindingStatus" NOT NULL DEFAULT 'OPEN',
    "source" "EvidenceSource" NOT NULL,
    "description" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "remediation" TEXT NOT NULL,
    "affectedConfig" VARCHAR(200),
    "evidence" JSONB NOT NULL,
    "detectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(3),
    "statusNote" VARCHAR(500),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SecurityFinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertRule" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "environmentId" UUID,
    "endpointId" UUID,
    "name" VARCHAR(120) NOT NULL,
    "category" "AlertCategory" NOT NULL,
    "type" "AlertRuleType" NOT NULL,
    "severity" "Severity" NOT NULL,
    "groupBy" "AlertGroupBy" NOT NULL DEFAULT 'ENVIRONMENT',
    "threshold" DOUBLE PRECISION NOT NULL,
    "windowSeconds" INTEGER NOT NULL,
    "minSampleSize" INTEGER NOT NULL DEFAULT 20,
    "cooldownSeconds" INTEGER NOT NULL DEFAULT 900,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AlertRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertRuleChannel" (
    "alertRuleId" UUID NOT NULL,
    "channelId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,

    CONSTRAINT "AlertRuleChannel_pkey" PRIMARY KEY ("alertRuleId","channelId")
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "alertRuleId" UUID NOT NULL,
    "category" "AlertCategory" NOT NULL,
    "severity" "Severity" NOT NULL,
    "status" "AlertStatus" NOT NULL DEFAULT 'OPEN',
    "title" VARCHAR(200) NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "evidence" JSONB NOT NULL,
    "dedupeKey" VARCHAR(200) NOT NULL,
    "triggeredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastTriggeredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMPTZ(3),
    "acknowledgedById" UUID,
    "resolvedAt" TIMESTAMPTZ(3),
    "resolvedById" UUID,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationChannel" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "type" "ChannelType" NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "config" JSONB NOT NULL,
    "encryptedSecret" BYTEA,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "NotificationChannel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "category" "AlertCategory" NOT NULL,
    "inApp" BOOLEAN NOT NULL DEFAULT true,
    "email" BOOLEAN NOT NULL DEFAULT true,
    "minSeverity" "Severity" NOT NULL DEFAULT 'MEDIUM',

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("organizationId","userId","category")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "alertId" UUID,
    "channelId" UUID,
    "userId" UUID,
    "type" "ChannelType" NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "title" VARCHAR(200) NOT NULL,
    "body" VARCHAR(2000) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" VARCHAR(60),
    "sentAt" TIMESTAMPTZ(3),
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIAnalysis" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "findingId" UUID,
    "requestedById" UUID NOT NULL,
    "kind" "AnalysisKind" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "question" VARCHAR(1000),
    "inputHash" BYTEA NOT NULL,
    "sanitizedInput" JSONB NOT NULL,
    "output" JSONB,
    "provider" VARCHAR(30) NOT NULL,
    "model" VARCHAR(80) NOT NULL,
    "promptVersion" VARCHAR(20) NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "errorCode" VARCHAR(60),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AIAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Report" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "type" "ReportType" NOT NULL,
    "format" "ReportFormat" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "periodStart" TIMESTAMPTZ(3) NOT NULL,
    "periodEnd" TIMESTAMPTZ(3) NOT NULL,
    "file" BYTEA,
    "fileSize" INTEGER,
    "errorCode" VARCHAR(60),
    "requestedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "organizationId" UUID,
    "actorUserId" UUID,
    "action" VARCHAR(80) NOT NULL,
    "targetType" VARCHAR(40),
    "targetId" UUID,
    "metadata" JSONB,
    "ipMasked" VARCHAR(45),
    "requestId" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "plan" "PlanTier" NOT NULL DEFAULT 'FREE',
    "monthlyEventLimit" INTEGER NOT NULL,
    "monthlyTokenLimit" INTEGER NOT NULL DEFAULT 0,
    "currentPeriodStart" TIMESTAMPTZ(3) NOT NULL,
    "currentPeriodEnd" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageRecord" (
    "organizationId" UUID NOT NULL,
    "metric" "UsageMetric" NOT NULL,
    "day" DATE NOT NULL,
    "quantity" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "UsageRecord_pkey" PRIMARY KEY ("organizationId","metric","day")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_refreshTokenHash_key" ON "Session"("refreshTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "Session_previousTokenHash_key" ON "Session"("previousTokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_revokedAt_idx" ON "Session"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_tokenHash_key" ON "VerificationToken"("tokenHash");

-- CreateIndex
CREATE INDEX "VerificationToken_userId_purpose_idx" ON "VerificationToken"("userId", "purpose");

-- CreateIndex
CREATE INDEX "VerificationToken_expiresAt_idx" ON "VerificationToken"("expiresAt");

-- CreateIndex
CREATE INDEX "OrganizationMember_userId_idx" ON "OrganizationMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "OrganizationMember_organizationId_userId_key" ON "OrganizationMember"("organizationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Invitation_tokenHash_key" ON "Invitation"("tokenHash");

-- CreateIndex
CREATE INDEX "Invitation_organizationId_email_idx" ON "Invitation"("organizationId", "email");

-- CreateIndex
CREATE INDEX "Project_organizationId_createdAt_idx" ON "Project"("organizationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Project_id_organizationId_key" ON "Project"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Environment_projectId_type_key" ON "Environment"("projectId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "Environment_id_organizationId_key" ON "Environment"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "APIKey_prefix_key" ON "APIKey"("prefix");

-- CreateIndex
CREATE INDEX "APIKey_environmentId_revokedAt_idx" ON "APIKey"("environmentId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Endpoint_environmentId_method_route_key" ON "Endpoint"("environmentId", "method", "route");

-- CreateIndex
CREATE UNIQUE INDEX "Endpoint_id_organizationId_key" ON "Endpoint"("id", "organizationId");

-- CreateIndex
CREATE INDEX "IngestionBatch_processedAt_idx" ON "IngestionBatch"("processedAt");

-- CreateIndex
CREATE INDEX "MonitoringEvent_environmentId_occurredAt_idx" ON "MonitoringEvent"("environmentId", "occurredAt");

-- CreateIndex
CREATE INDEX "MonitoringEvent_endpointId_occurredAt_idx" ON "MonitoringEvent"("endpointId", "occurredAt");

-- CreateIndex
CREATE INDEX "EndpointMetric_environmentId_granularity_bucketStart_idx" ON "EndpointMetric"("environmentId", "granularity", "bucketStart");

-- CreateIndex
CREATE INDEX "EndpointMetric_granularity_bucketStart_idx" ON "EndpointMetric"("granularity", "bucketStart");

-- CreateIndex
CREATE UNIQUE INDEX "MonitoredTarget_id_organizationId_key" ON "MonitoredTarget"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "MonitoredTarget_environmentId_organizationId_key" ON "MonitoredTarget"("environmentId", "organizationId");

-- CreateIndex
CREATE INDEX "UptimeCheck_checkedAt_idx" ON "UptimeCheck"("checkedAt");

-- CreateIndex
CREATE INDEX "ApiSpec_environmentId_createdAt_idx" ON "ApiSpec"("environmentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApiSpec_environmentId_contentHash_key" ON "ApiSpec"("environmentId", "contentHash");

-- CreateIndex
CREATE INDEX "PostureSnapshot_environmentId_lastSeenAt_idx" ON "PostureSnapshot"("environmentId", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "PostureSnapshot_environmentId_contentHash_key" ON "PostureSnapshot"("environmentId", "contentHash");

-- CreateIndex
CREATE INDEX "SecurityScan_environmentId_createdAt_idx" ON "SecurityScan"("environmentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityScan_id_organizationId_key" ON "SecurityScan"("id", "organizationId");

-- CreateIndex
CREATE INDEX "SecurityFinding_environmentId_status_severity_idx" ON "SecurityFinding"("environmentId", "status", "severity");

-- CreateIndex
CREATE INDEX "SecurityFinding_organizationId_status_detectedAt_idx" ON "SecurityFinding"("organizationId", "status", "detectedAt");

-- CreateIndex
CREATE INDEX "SecurityFinding_lastScanId_idx" ON "SecurityFinding"("lastScanId");

-- CreateIndex
CREATE INDEX "SecurityFinding_endpointId_idx" ON "SecurityFinding"("endpointId");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityFinding_environmentId_fingerprint_key" ON "SecurityFinding"("environmentId", "fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityFinding_id_organizationId_key" ON "SecurityFinding"("id", "organizationId");

-- CreateIndex
CREATE INDEX "AlertRule_projectId_enabled_idx" ON "AlertRule"("projectId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "AlertRule_id_organizationId_key" ON "AlertRule"("id", "organizationId");

-- CreateIndex
CREATE INDEX "AlertRuleChannel_channelId_idx" ON "AlertRuleChannel"("channelId");

-- CreateIndex
CREATE INDEX "Alert_organizationId_status_triggeredAt_idx" ON "Alert"("organizationId", "status", "triggeredAt");

-- CreateIndex
CREATE INDEX "Alert_environmentId_category_triggeredAt_idx" ON "Alert"("environmentId", "category", "triggeredAt");

-- CreateIndex
CREATE INDEX "Alert_alertRuleId_idx" ON "Alert"("alertRuleId");

-- CreateIndex
CREATE UNIQUE INDEX "Alert_id_organizationId_key" ON "Alert"("id", "organizationId");

-- CreateIndex
CREATE INDEX "NotificationChannel_organizationId_idx" ON "NotificationChannel"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationChannel_id_organizationId_key" ON "NotificationChannel"("id", "organizationId");

-- CreateIndex
CREATE INDEX "NotificationPreference_userId_idx" ON "NotificationPreference"("userId");

-- CreateIndex
CREATE INDEX "Notification_userId_organizationId_createdAt_idx" ON "Notification"("userId", "organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_status_createdAt_idx" ON "Notification"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_alertId_idx" ON "Notification"("alertId");

-- CreateIndex
CREATE INDEX "Notification_channelId_idx" ON "Notification"("channelId");

-- CreateIndex
CREATE INDEX "AIAnalysis_projectId_createdAt_idx" ON "AIAnalysis"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "AIAnalysis_organizationId_inputHash_idx" ON "AIAnalysis"("organizationId", "inputHash");

-- CreateIndex
CREATE INDEX "AIAnalysis_findingId_idx" ON "AIAnalysis"("findingId");

-- CreateIndex
CREATE INDEX "Report_projectId_createdAt_idx" ON "Report"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "Report_expiresAt_idx" ON "Report"("expiresAt");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_createdAt_idx" ON "AuditLog"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorUserId_createdAt_idx" ON "AuditLog"("actorUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_organizationId_key" ON "Subscription"("organizationId");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationToken" ADD CONSTRAINT "VerificationToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationMember" ADD CONSTRAINT "OrganizationMember_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationMember" ADD CONSTRAINT "OrganizationMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Environment" ADD CONSTRAINT "Environment_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "APIKey" ADD CONSTRAINT "APIKey_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Endpoint" ADD CONSTRAINT "Endpoint_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestionBatch" ADD CONSTRAINT "IngestionBatch_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EndpointMetric" ADD CONSTRAINT "EndpointMetric_endpointId_organizationId_fkey" FOREIGN KEY ("endpointId", "organizationId") REFERENCES "Endpoint"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitoredTarget" ADD CONSTRAINT "MonitoredTarget_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UptimeCheck" ADD CONSTRAINT "UptimeCheck_targetId_organizationId_fkey" FOREIGN KEY ("targetId", "organizationId") REFERENCES "MonitoredTarget"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiSpec" ADD CONSTRAINT "ApiSpec_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostureSnapshot" ADD CONSTRAINT "PostureSnapshot_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityScan" ADD CONSTRAINT "SecurityScan_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_lastScanId_organizationId_fkey" FOREIGN KEY ("lastScanId", "organizationId") REFERENCES "SecurityScan"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_endpointId_organizationId_fkey" FOREIGN KEY ("endpointId", "organizationId") REFERENCES "Endpoint"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertRule" ADD CONSTRAINT "AlertRule_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertRuleChannel" ADD CONSTRAINT "AlertRuleChannel_alertRuleId_organizationId_fkey" FOREIGN KEY ("alertRuleId", "organizationId") REFERENCES "AlertRule"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertRuleChannel" ADD CONSTRAINT "AlertRuleChannel_channelId_organizationId_fkey" FOREIGN KEY ("channelId", "organizationId") REFERENCES "NotificationChannel"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_environmentId_organizationId_fkey" FOREIGN KEY ("environmentId", "organizationId") REFERENCES "Environment"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_alertRuleId_organizationId_fkey" FOREIGN KEY ("alertRuleId", "organizationId") REFERENCES "AlertRule"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationChannel" ADD CONSTRAINT "NotificationChannel_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_alertId_organizationId_fkey" FOREIGN KEY ("alertId", "organizationId") REFERENCES "Alert"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_channelId_organizationId_fkey" FOREIGN KEY ("channelId", "organizationId") REFERENCES "NotificationChannel"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIAnalysis" ADD CONSTRAINT "AIAnalysis_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIAnalysis" ADD CONSTRAINT "AIAnalysis_findingId_organizationId_fkey" FOREIGN KEY ("findingId", "organizationId") REFERENCES "SecurityFinding"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "Project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageRecord" ADD CONSTRAINT "UsageRecord_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

