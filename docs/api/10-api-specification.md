# 10. API specification

Base path `/api/v1`. The final reference is generated from the Zod schemas as OpenAPI 3.1, so code and documentation cannot drift apart. This document is the plan it is built from.

## 10.1 Conventions

**Authentication**

| Caller | How |
| --- | --- |
| Dashboard | `Authorization: Bearer <access token>` |
| SDK | `Authorization: Bearer <API key>`, only for `/ingestion/*` |
| Refresh and logout | `HttpOnly` cookie, plus an `Origin` check |

**Choosing the organization.** Every tenant route needs the header `X-Organization-Id`, except `/organizations/:id/*`, where it is in the path. A missing or malformed header gives 400. The header only *selects* an organization; the server checks membership each time. A resource in another organization returns `404`, not `403`, so its existence is not revealed.

**Success** responses return the resource directly. Lists return:

```json
{ "data": [], "page": { "nextCursor": "b3BhcXVl", "hasMore": true } }
```

**Errors** always use Problem Details (RFC 9457):

```json
{
  "type": "urn:sentinelapi:error:validation-failed",
  "title": "Request validation failed",
  "status": 400,
  "code": "VALIDATION_FAILED",
  "requestId": "req_3f0c...",
  "errors": [{ "path": "name", "message": "Must be at most 120 characters" }]
}
```

| Status | Codes |
| --- | --- |
| 400 | `VALIDATION_FAILED`, `INVALID_CURSOR`, `BAD_REQUEST` (for example malformed JSON) |
| 401 | `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `INVALID_API_KEY` |
| 403 | `FORBIDDEN`, `EMAIL_NOT_VERIFIED`, `AI_DISABLED` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT`, `ENVIRONMENT_MISMATCH`, `TARGET_NOT_VERIFIED` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 429 | `RATE_LIMITED`, `QUOTA_EXCEEDED`, with `Retry-After` |
| 500 | `INTERNAL_ERROR`, never with internal details |
| 503 | `OVERLOADED`, with `Retry-After` |

**Pagination.** `limit` (1 to 100, default 25) and `cursor`. Cursors are used instead of page numbers because new rows keep arriving at the top, and page numbers would repeat or skip rows.

**Sorting.** Lists are sorted newest first. Where a route offers sorting: `sort=-detectedAt`; a minus means descending.

**Filtering.** Plain query parameters; repeat one to mean "or": `severity=HIGH&severity=CRITICAL`.

**Time ranges.** `from` and `to` in ISO 8601 UTC. `from` is included, `to` is not. Longest range 400 days.

**Validation.** Unknown body fields are rejected, strings have maximum lengths, and bodies are limited to 64 KB unless stated.

**Long-running work** returns `202` and a resource with a `status` to poll.

## 10.2 Roles and permissions

| Permission | Viewer | Developer | Admin | Owner |
| --- | --- | --- | --- | --- |
| `project:read`: dashboards, findings, alerts, reports | ✓ | ✓ | ✓ | ✓ |
| `alert:ack`: acknowledge and resolve alerts | | ✓ | ✓ | ✓ |
| `finding:update`: change finding status | | ✓ | ✓ | ✓ |
| `scan:run`: scans and OpenAPI uploads | | ✓ | ✓ | ✓ |
| `ai:use`, `report:create` | | ✓ | ✓ | ✓ |
| `alert_rule:write` | | ✓ | ✓ | ✓ |
| `api_key:write` | | ✓ | ✓ | ✓ |
| `project:write`: projects, environments, targets | | | ✓ | ✓ |
| `channel:write`: channels and webhooks | | | ✓ | ✓ |
| `member:write`: invite, remove, change roles | | | ✓ | ✓ |
| `org:read_admin`: audit log, usage | | | ✓ | ✓ |
| `org:write`: settings, AI opt-in | | | ✓ | ✓ |
| `org:delete`: delete, transfer ownership | | | | ✓ |

An Admin cannot change or remove the Owner or other Admins. Production API keys need Admin. `SUPER_ADMIN` is a platform role and gives **no** organization permissions.

"Member" in the tables below means any role. The matrix lives in `packages/shared/src/permissions.ts`, and a test checks every role against every route.

## 10.3 Auth and profile (M3)

| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /auth/register` | Public | Always 202 with the same message |
| `POST /auth/verify-email` | Public | One-time token **and** password; signs in |
| `POST /auth/resend-verification` | Public | Always 202 |
| `POST /auth/login` | Public | Access token, plus refresh cookie |
| `POST /auth/refresh` | Cookie | New access token, new cookie |
| `POST /auth/logout` | Cookie | Revokes the session |
| `POST /auth/forgot-password` | Public | Always 202 |
| `POST /auth/reset-password` | Public | Also revokes every session |
| `GET /me` | User | Profile |
| `PATCH /me` | User | Change name |
| `DELETE /me` | User | Delete account; needs the password |
| `POST /me/change-password` | User | Needs the current password |
| `GET /me/sessions` | User | Active sessions |
| `DELETE /me/sessions/:id` | User | Revoke one |
| `GET /me/notification-preferences` | Member | Preferences in this organization (M4) |
| `PUT /me/notification-preferences` | Member | Replace them (M4) |

**`POST /auth/login`**

```json
// request
{ "email": "dev@example.com", "password": "..." }
// 200
{ "accessToken": "eyJ...", "expiresIn": 600, "user": { "id": "...", "name": "..." } }
```

A wrong email and a wrong password give the same 401, after the same amount of work.

## 10.4 Organizations (M3)

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /organizations` | User | Those the user belongs to |
| `POST /organizations` | Verified user | Creator becomes Owner |
| `GET /organizations/:id` | Member | |
| `PATCH /organizations/:id` | `org:write` | Name, slug; `aiEnabled` from M7 |
| `DELETE /organizations/:id` | `org:delete` | Soft delete; name typed to confirm |
| `POST /organizations/:id/transfer-ownership` | `org:delete` | To an existing member; needs the password |
| `GET /organizations/:id/members` | Member | |
| `PATCH /organizations/:id/members/:userId` | `member:write` | Change role |
| `DELETE /organizations/:id/members/:userId` | `member:write`, or yourself | Remove or leave |
| `GET /organizations/:id/invitations` | `member:write` | Pending |
| `POST /organizations/:id/invitations` | `member:write` | Valid for 7 days |
| `DELETE /organizations/:id/invitations/:invitationId` | `member:write` | Revoke |
| `POST /invitations/accept` | User | Email must match the invitation |
| `GET /organizations/:id/audit-logs` | `org:read_admin` | Filter by actor, action, time |
| `GET /organizations/:id/usage` | `org:read_admin` | Counts (M4), limits (M8) |

## 10.5 Projects, environments and keys (M3)

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /projects` | `project:read` | |
| `POST /projects` | `project:write` | Also creates three environments |
| `GET /projects/:id` | `project:read` | Includes environments |
| `PATCH /projects/:id` | `project:write` | Name, slug, description; monthly report from M8 |
| `DELETE /projects/:id` | `project:write` | Soft delete |
| `PATCH /environments/:id` | `project:write` | Monitoring, retention; scan schedule from M5 |
| `GET /environments/:id/api-keys` | `project:read` | Prefix and last use, never the key |
| `POST /environments/:id/api-keys` | `api_key:write` | Returns the full key **once** |
| `DELETE /api-keys/:id` | `api_key:write` | Revoke; the cached key is deleted at once |

## 10.6 Ingestion (M4)

| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /ingestion/events` | API key | Up to 500 events, 512 KB unpacked |
| `POST /ingestion/posture` | API key | Configuration report of the plugin, 60 per hour per key (M5) |

```json
// POST /ingestion/events
{
  "batchId": "0193d1c2-7b1e-7c3a-9f00-1a2b3c4d5e6f",
  "environment": "production",
  "sdk": { "name": "@sentinelapi/node", "version": "0.1.0" },
  "droppedCount": 0,
  "events": [
    {
      "occurredAt": "2026-12-17T10:15:30.123Z",
      "method": "GET",
      "route": "/users/:id",
      "status": 200,
      "durationMs": 12.4,
      "errorCategory": "NONE",
      "correlationId": "c-8f2a"
    }
  ]
}
// 202
{ "accepted": 1, "rejected": 0 }
```

- The organization comes from the API key. A body that tries to name one is rejected.
- Bad events are rejected one by one, with the count and first reason, so one bad event does not lose the batch. A malformed envelope gives 400.
- An empty `events` list is a heartbeat.
- Compressed bodies are limited *after* unpacking, which stops decompression bombs.

## 10.7 Monitoring and uptime (M4)

| Method and path | Access | Filters and sorting |
| --- | --- | --- |
| `GET /projects/:id/metrics` | `project:read` | `environmentId` (required), `endpointId`, `from`, `to` |
| `GET /projects/:id/endpoints` | `project:read` | `environmentId` (required), `from`, `to`. Returns all endpoints, at most 1,001; the page sorts and searches |
| `GET /projects/:id/health` | `project:read` | Current state of each environment |
| `GET /projects/:id/events` | `project:read` | Raw events, up to 7 days: `environmentId` (required), `endpointId`, `failedOnly` |
| `GET /endpoints/:id` | `project:read` | Numbers come from `metrics` with `endpointId` |
| `PATCH /endpoints/:id` | `project:write` | `isSensitive` |
| `GET /environments/:id/target` | `project:read` | Target and verification state |
| `PUT /environments/:id/target` | `project:write` | Set URL; resets verification |
| `DELETE /environments/:id/target` | `project:write` | |
| `POST /environments/:id/target/verify` | `project:write` | Check DNS or file now |
| `GET /environments/:id/uptime` | `project:read` | `from`, `to` |

```json
// GET /projects/:id/metrics
{
  "resolutionSeconds": 300,
  "totals": { "requests": 48210, "successful": 46902, "clientErrors": 1251, "failed": 57,
              "errorRate": 0.0012, "avgMs": 41.2, "p95Ms": 130, "p99Ms": 310 },
  "series": [
    { "at": "2026-12-17T10:00:00.000Z", "requests": 168, "failed": 0, "avgMs": 39.8, "p95Ms": 122, "p99Ms": 290,
      "status": { "2xx": 160, "3xx": 3, "4xx": 5, "5xx": 0, "aborted": 0 } }
  ]
}
```

## 10.8 Alerts and notifications (M4)

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /alerts` | `project:read` | Filter `projectId`, `environmentId`, `status`, `category`, `severity`, time |
| `GET /alerts/:id` | `project:read` | With evidence and delivery history |
| `PATCH /alerts/:id` | `alert:ack` | `{ "status": "ACKNOWLEDGED" }` or `"RESOLVED"` |
| `GET /alert-rules` | `project:read` | Filter `projectId` |
| `POST /alert-rules` | `alert_rule:write` | |
| `PATCH /alert-rules/:id` | `alert_rule:write` | |
| `DELETE /alert-rules/:id` | `alert_rule:write` | Soft delete |
| `GET /notification-channels` | `project:read` | Addresses are hidden below the Admin role |
| `POST /notification-channels` | `channel:write` | Email in M4, webhook in M6; signing secret shown once |
| `PATCH /notification-channels/:id` | `channel:write` | |
| `DELETE /notification-channels/:id` | `channel:write` | |
| `POST /notification-channels/:id/test` | `channel:write` | Sends a test message |
| `GET /notifications` | Member | Own in-app list |
| `POST /notifications/mark-read` | Member | IDs, or all |

## 10.9 Security (M5) and threats (M6)

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /projects/:id/security-scans` | `project:read` | Latest 20; `environmentId` required |
| `POST /projects/:id/security-scans` | `scan:run` | 202; `environmentId`, `includeSafeChecks` |
| `GET /security-scans/:id` | `project:read` | Status and coverage |
| `GET /projects/:id/findings` | `project:read` | `environmentId` required; filter `severity`, `status`, `ruleId`. At most 500, most severe first, with `truncated` |
| `GET /security/findings/:id` | `project:read` | Full detail |
| `PATCH /security/findings/:id` | `finding:update` | Status and note; a note is required for an accepted risk or a false positive |
| `GET /projects/:id/security-score` | `project:read` | Score, coverage, skipped rules with reasons, deductions; `environmentId` required |
| `GET /environments/:id/api-specs` | `project:read` | |
| `POST /environments/:id/api-specs` | `scan:run` | `{ "content": "..." }` with JSON or YAML text, up to 2 MB. OpenAPI 3.0 and 3.1; starts a scan |
| `GET /projects/:id/threats/summary` | `project:read` | Threat and abuse totals, top clients (M6) |

`includeSafeChecks` gives `409 TARGET_NOT_VERIFIED` without a verified target. `FIXED` cannot be set by hand; only a scan that ran the check can set it. Remote `$ref` links in uploaded files are never fetched.

## 10.10 AI (M7) and reports (M8)

| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /ai/explain-finding` | `ai:use` | 202; `{ "findingId" }` |
| `POST /ai/analyze-project` | `ai:use` | 202; `{ "projectId", "from", "to" }` |
| `POST /ai/ask` | `ai:use` | 202; `{ "projectId", "question" }` |
| `GET /ai/analyses` | `project:read` | Filter `projectId`, `kind` |
| `GET /ai/analyses/:id` | `project:read` | Evidence, explanation, what was sent |
| `GET /projects/:id/reports` | `project:read` | |
| `POST /projects/:id/reports` | `report:create` | 202; type, format, period |
| `GET /reports/:id` | `project:read` | Status |
| `GET /reports/:id/download` | `project:read` | File as attachment |

## 10.11 Operations

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /health/live` | Internal network | The process is running |
| `GET /health/ready` | Internal network | PostgreSQL and Redis can be reached |
| `GET /api/v1/openapi.json` | Public outside production | API description |
| `GET /admin/overview` | `SUPER_ADMIN` | Platform totals (M8) |
| `GET /admin/organizations` | `SUPER_ADMIN` | Metadata only (M8) |

Health routes have no `/api/v1` prefix and are not exposed by Nginx.

## 10.12 Rate limits

Counted in Redis so all containers share them. Responses carry `RateLimit` headers. Starting values, all configurable:

| Scope | Limit |
| --- | --- |
| Login, per IP | 20 per 15 min |
| Login, per account and network | 5 failures, then growing delays up to 15 min |
| Login, per account | 50 failures from anywhere, then the same delays |
| Links from emails, per IP | 20 per 15 min |
| Confirming with a password, per user | 10 per 15 min |
| Register, forgot password, resend, per IP | 5 per hour |
| Dashboard, per user | 300 per min |
| Ingestion, per API key | 600 batches per min |
| Security scans, per environment | 10 per hour |
| Target verification, per environment | 10 per hour |
| AI, per user | 20 per hour, plus the token limit of the plan |
| Reports, per project | 20 per day |

## 10.13 Changes from your starting list

| Change | Reason |
| --- | --- |
| `X-Organization-Id` on flat routes such as `/projects` and `/alerts` | One consistent place for the tenant check |
| AI routes return 202 and are polled | Model calls can take many seconds |
| Added `GET` routes for scans, rules, analyses and channels | Pages need to list them |
| Added `/ingestion/posture` | Configuration facts change rarely; sending them with every batch would be wasteful |
