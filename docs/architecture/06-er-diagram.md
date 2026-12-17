# 6. Entity relationship diagrams

There are 30 tables, so the diagram is split by area. Only important columns are shown; the [full schema](07-database.md#78-prisma-schema) is the reference. Every tenant-owned table also has `organizationId`, even where the diagram leaves it out.

## 6.1 Identity and tenancy

```mermaid
erDiagram
  User ||--o{ Session : has
  User ||--o{ VerificationToken : has
  User ||--o{ OrganizationMember : "belongs through"
  User ||--o{ Invitation : sends
  Organization ||--o{ OrganizationMember : has
  Organization ||--o{ Invitation : has
  Organization ||--o{ Project : owns
  Organization ||--|| Subscription : has
  Organization ||--o{ UsageRecord : has
  Organization |o--o{ AuditLog : records
  Project ||--|{ Environment : "has up to 3"
  Environment ||--o{ APIKey : has

  User {
    uuid id PK
    string email UK
    string passwordHash
    enum platformRole
  }
  Session {
    uuid id PK
    uuid userId FK
    bytes refreshTokenHash UK
    datetime expiresAt
    datetime revokedAt
  }
  VerificationToken {
    uuid id PK
    uuid userId FK
    enum purpose
    bytes tokenHash UK
  }
  Organization {
    uuid id PK
    string slug
    boolean aiEnabled
    datetime deletedAt
  }
  OrganizationMember {
    uuid id PK
    uuid organizationId FK
    uuid userId FK
    enum role
  }
  Invitation {
    uuid id PK
    uuid organizationId FK
    string email
    enum role
    bytes tokenHash UK
  }
  Project {
    uuid id PK
    uuid organizationId FK
    string slug
    datetime deletedAt
  }
  Environment {
    uuid id PK
    uuid projectId FK
    enum type
    int rawRetentionDays
    int securityScore
  }
  APIKey {
    uuid id PK
    uuid environmentId FK
    string prefix UK
    bytes secretHash
    datetime revokedAt
  }
  Subscription {
    uuid id PK
    uuid organizationId FK
    enum plan
    int monthlyEventLimit
  }
  UsageRecord {
    uuid organizationId PK
    enum metric PK
    date day PK
    bigint quantity
  }
  AuditLog {
    uuid id PK
    uuid organizationId FK
    uuid actorUserId
    string action
  }
```

## 6.2 Monitoring

```mermaid
erDiagram
  Environment ||--o{ Endpoint : has
  Environment ||--o{ IngestionBatch : received
  Environment ||--o| MonitoredTarget : has
  Endpoint ||--o{ EndpointMetric : "summarised in"
  Endpoint ||..o{ MonitoringEvent : "referenced by, no foreign key"
  MonitoredTarget ||--o{ UptimeCheck : has

  Environment {
    uuid id PK
    datetime lastSeenAt
  }
  Endpoint {
    uuid id PK
    uuid environmentId FK
    string method
    string route
    boolean isSensitive
  }
  IngestionBatch {
    uuid environmentId PK
    uuid batchId PK
    int eventCount
  }
  MonitoringEvent {
    datetime occurredAt PK
    uuid id PK
    uuid environmentId
    uuid endpointId
    int statusCode
    float durationMs
  }
  EndpointMetric {
    uuid endpointId PK
    enum granularity PK
    datetime bucketStart PK
    int requestCount
    int count5xx
    intarray latencyBuckets
  }
  MonitoredTarget {
    uuid id PK
    uuid environmentId FK
    string baseUrl
    datetime verifiedAt
  }
  UptimeCheck {
    uuid targetId PK
    datetime checkedAt PK
    boolean isUp
    int latencyMs
  }
```

## 6.3 Security, AI and reports

```mermaid
erDiagram
  Environment ||--o{ ApiSpec : has
  Environment ||--o{ PostureSnapshot : reports
  Environment ||--o{ SecurityScan : has
  Environment ||--o{ SecurityFinding : has
  SecurityScan ||--o{ SecurityFinding : "last seen in"
  Endpoint |o--o{ SecurityFinding : affects
  SecurityFinding |o--o{ AIAnalysis : "explained by"
  Project ||--o{ AIAnalysis : has
  Project ||--o{ Report : has

  ApiSpec {
    uuid id PK
    uuid environmentId FK
    bytes contentHash
    json document
  }
  PostureSnapshot {
    uuid id PK
    uuid environmentId FK
    bytes contentHash
    json data
  }
  SecurityScan {
    uuid id PK
    uuid environmentId FK
    enum status
    json checksSkipped
    int score
  }
  SecurityFinding {
    uuid id PK
    uuid environmentId FK
    uuid lastScanId FK
    uuid endpointId FK
    string ruleId
    bytes fingerprint
    enum severity
    enum status
    json evidence
  }
  AIAnalysis {
    uuid id PK
    uuid projectId FK
    uuid findingId FK
    enum kind
    json sanitizedInput
    json output
  }
  Report {
    uuid id PK
    uuid projectId FK
    enum type
    enum format
    datetime expiresAt
  }
```

## 6.4 Alerts and notifications

```mermaid
erDiagram
  Project ||--o{ AlertRule : has
  AlertRule ||--o{ Alert : triggers
  Environment ||--o{ Alert : "happens in"
  AlertRule ||--o{ AlertRuleChannel : "sends to"
  NotificationChannel ||--o{ AlertRuleChannel : "used by"
  Organization ||--o{ NotificationChannel : has
  Organization ||--o{ Notification : has
  Organization ||--o{ NotificationPreference : has
  User ||--o{ NotificationPreference : sets
  User |o--o{ Notification : receives
  Alert |o--o{ Notification : produces
  NotificationChannel |o--o{ Notification : delivers

  AlertRule {
    uuid id PK
    uuid projectId FK
    enum category
    enum type
    float threshold
    int windowSeconds
    enum groupBy
  }
  AlertRuleChannel {
    uuid alertRuleId PK
    uuid channelId PK
  }
  Alert {
    uuid id PK
    uuid alertRuleId FK
    uuid environmentId FK
    enum status
    string reason
    json evidence
    string dedupeKey
  }
  NotificationChannel {
    uuid id PK
    uuid organizationId FK
    enum type
    json config
    bytes encryptedSecret
  }
  NotificationPreference {
    uuid organizationId PK
    uuid userId PK
    enum category PK
    enum minSeverity
  }
  Notification {
    uuid id PK
    uuid alertId FK
    uuid channelId FK
    uuid userId FK
    enum status
    datetime readAt
  }
```
