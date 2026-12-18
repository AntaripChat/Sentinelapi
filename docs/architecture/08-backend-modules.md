# 8. Backend modules

## 8.1 Rules for every module

```text
modules/<name>/
├── <name>.routes.ts       HTTP only: schema, permission, call the service
├── <name>.service.ts      business rules
├── <name>.repository.ts   database access, always takes a TenantContext
├── <name>.jobs.ts         BullMQ handlers, if any
├── index.ts               the only file other modules may import
└── __tests__/
```

1. Modules talk to each other only through `index.ts`. A lint rule enforces it.
2. Dependencies point one way (8.2). If two modules need each other, the shared part moves down.
3. Every route declares a permission. The server **refuses to start** if a route has none and is not marked public.
4. Request and response schemas come from `packages/shared`, so the frontend uses the same types.

## 8.2 Overview

| Module | Responsibility | May use | Modes | Milestone |
| --- | --- | --- | --- | --- |
| `platform` | Guards, tenant context, errors, queues, `SafeHttpClient` | none | all | M2 |
| `audit` | Append audit entries | platform | all | M3 |
| `email` | Queue and send messages | platform | api, worker | M3 |
| `auth` | Accounts, sessions, tokens | audit, email | api | M3 |
| `organizations` | Organizations, members, invitations, roles | auth, audit, email | api | M3 |
| `projects` | Projects, environments, API keys | organizations, audit | api, ingest | M3 |
| `ingestion` | Accept batches, save events, update metrics | projects, usage | ingest, worker | M4 |
| `monitoring` | Metrics, endpoints, health | projects | api, worker | M4 |
| `uptime` | Verified targets and uptime checks | projects, audit | api, worker | M4 |
| `notifications` | Channels, preferences, delivery | organizations | api, worker | M4, webhooks in M6 |
| `alerts` | Rules, alert life cycle | notifications, projects | api, worker | M4 |
| `detection` | Evaluate rules every minute | monitoring, uptime, alerts | worker | M4 health, M6 threat and abuse |
| `security` | Evidence, scans, findings, score | monitoring, uptime, alerts | api, worker | M5 |
| `ai` | Sanitize, call the provider, store answers | security, monitoring, usage | api, worker | M7 |
| `reports` | Build PDF and CSV files | security, monitoring, uptime, alerts, usage | api, worker | M8 |
| `usage` | Metering and plan limits | platform | all | M4 counting, M8 limits |
| `admin` | Platform statistics for the Super Admin | usage, audit | api | M8 |

## 8.3 Background jobs

| Queue | Work | Trigger | Retries |
| --- | --- | --- | --- |
| `ingest` | Save a batch, update minute metrics | Each batch | 5 |
| `detect` | Evaluate alert rules | Every minute | 1, the next run covers it |
| `uptime` | Check verified targets | Every 1, 2, 5 or 10 minutes per target | 0, a failure *is* the result |
| `scan` | Run a security scan | User, daily schedule, OpenAPI upload, changed configuration report | 2 |
| `email` | Send one account or invitation email | Auth, organizations | 6 |
| `notify` | Deliver one notification | Outbox | 6, over about an hour |
| `ai` | One analysis | User | 2 |
| `report` | Build one report | User, monthly | 2 |
| `maintenance` | Rollups every 5 minutes, partitions, retention, purge, outbox sweeper, and starting the checks of each minute | Schedule | 3 |

Every tenant job carries `organizationId` and opens its own tenant transaction. All handlers are safe to run twice. Jobs that use up their retries are kept for inspection and raise an operator alert.

## 8.4 `auth`

- **Passwords:** Argon2id with 64 MiB memory, 3 iterations, 1 lane, which is above the OWASP minimum. Length 12 to 128, with no forced symbol rules. A short built-in list of common long passwords, very repetitive ones, and ones containing the user's name or email are refused. This is not a check against leaked passwords; that is a possible later addition.
- **Access token:** JWT, HS256, 10 minutes, containing only user ID and session ID. One service both signs and verifies, so a shared secret is enough. Changing the secret only makes browsers fetch a new token.
- **Refresh token:** 256 random bits, stored as SHA-256, replaced on each use, valid for 30 days at most.
- **Reuse detection:** if a replaced token is presented again, the session is revoked. A 10-second grace period covers two tabs refreshing at once.
- **Confirming an email needs the link and the password.** With the link alone, an attacker could register a victim's address and wait for the victim to click.
- **Links carry the token after `#`**, a part browsers never send to a server, so it stays out of access logs.
- **No account discovery:** register, forgot password and resend verification answer the same way whether or not the email exists.
- **Brute force:** limits by IP, and growing delays after 5 failures for one account from one network. The owner on another network is not affected. After 50 failures from anywhere, the whole account is slowed down as well.

## 8.5 `organizations` and `projects`

One organization has exactly one Owner. The database enforces it, so a transfer demotes first and promotes second in one transaction. Nobody can grant a role higher than their own, and nobody can change their own role.

Creating an organization sets the tenant context to its new ID first, because row-level security also applies to inserts. Creating a project also creates its three environments and, from M4, the default alert rules.

**API keys** look like `snt_prod_8f3kq2ab_<43 random characters>`. The prefix finds the row; the hash of the whole key is compared in constant time. SHA-256 is right here and Argon2id is not: slow hashing protects weak human passwords, while a 256-bit random key cannot be guessed, and this check runs on every batch. A key belongs to one environment and can do exactly one thing: send telemetry. A leaked key cannot read anything.

## 8.6 `@sentinelapi/node` SDK

```ts
app.register(SentinelAPI({
  apiKey: process.env.SENTINEL_API_KEY,
  endpoint: 'https://sentinel.example.com',
  environment: 'production',
}));
```

Options for posture (M5), client tracking and consumers (M6) are listed here already, but the SDK offers them only from that milestone on.

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Turn everything off, for example in tests |
| `environment` | required | Must match the key's environment; a mismatch is rejected with a clear message |
| `flushIntervalMs` | 5000 | Longest wait before sending |
| `maxBatchSize` | 500 | Events per request |
| `maxBufferSize` | 10,000 | Oldest events are dropped beyond this, and counted |
| `ignoreRoutes` | `[]` | Routes never reported |
| `posture` | `true` | Send route table and configuration facts |
| `clientTracking` | `'off'` | `'masked'` adds a hashed and a shortened client IP |
| `identifyConsumer` | none | Function returning a consumer ID; hashed before sending |
| `beforeSend` | none | Last chance to change or drop an event |
| `onError` | none | Called with SDK problems; they are never thrown |

**What is collected:** method, route pattern such as `/users/:id`, status, duration, time, error category and correlation ID.

**What the SDK never reads:** request and response bodies, query strings, cookie values, and the value of `Authorization` or any API key header. It records only *whether* a credential was present.

**Details that matter**

- Routes come from Fastify's own route pattern, never the raw URL, which could contain tokens. Unknown paths are reported as `__unmatched__`. The SDK compares them locally with a short list of well-known probe paths and sends only a label such as `dotenv`.
- A correlation ID supplied by a caller is accepted only if it is at most 64 characters of letters, digits, `-` and `_`.
- IP hashing uses a key derived from the API key. This is **pseudonymous, not anonymous**: there are few enough IPv4 addresses that someone holding the key could test them all. That is why it is off by default and kept at most 7 days.
- On shutdown the SDK sends what it has, waiting at most 2 seconds.
- It is wrapped with `fastify-plugin`, its only runtime dependency. Without that, Fastify would limit its hooks to one part of the app.

## 8.7 `ingestion` and `monitoring`

`ingestion` follows the sequence in [diagram 5.2](05-architecture-diagram.md#52-ingestion-sequence). New endpoints are created on first sight, up to 1,000 per environment; anything beyond goes to `__other__`.

`monitoring` picks the rollup level from the requested range, so charts never receive more than a few hundred points:

| Range | Points |
| --- | --- |
| Up to 3 hours | 1 minute |
| Up to 24 hours | 5 minutes, summed from minute rows |
| Up to 14 days | 1 hour |
| Longer | 1 day |

Minute rows exist for 3 days, so a short range further back uses hourly points. The response states which resolution was used.

## 8.8 `uptime`

The customer enters a base URL and proves control by a DNS TXT record or a file at `/.well-known/sentinelapi-verification.txt`. They also confirm they are authorized to test it, which is written to the audit log. Verification is repeated weekly, and checks stop if it fails.

An uptime check is one GET to the health path, every 60 seconds or slower, with a 10-second timeout. Two failures in a row count as downtime, so one lost packet does not wake anyone. Checks run from one location in the MVP, so a network fault on our side can look like an outage; the alert text says this.

## 8.9 `security`

Rules are pure functions: `(evidence) => findings[]`. No database, no network, no clock. That makes them simple to test and repeatable.

| Rule | Finds | Evidence from | Severity | OWASP |
| --- | --- | --- | --- | --- |
| SEC-001 | Missing `Strict-Transport-Security` | Posture, safe check | Medium | API8 |
| SEC-002 | Missing `X-Content-Type-Options` and similar headers | Posture, safe check | Low | API8 |
| SEC-003 | Weak CORS: any origin accepted together with credentials | Posture, safe check | High | API8 |
| SEC-004 | No rate limiting observed | Posture, telemetry | Medium | API4 |
| SEC-005 | Plain HTTP served without redirect to HTTPS | Safe check | High | API8 |
| SEC-006 | Debug or internal endpoint reachable without credentials | Posture, telemetry | High, Critical in production | API8, API9 |
| SEC-007 | Error responses reveal stack traces | Safe check | Medium | API8 |
| SEC-008 | Write operation with no authentication declared | OpenAPI | High | API2, API5 |
| SEC-009 | Weak scheme: Basic auth, or API key in the query string | OpenAPI | Medium | API2 |
| SEC-010 | Route accepts input but has no validation schema | Posture, OpenAPI | Medium | API3, API8 |
| SEC-011 | Cookie without `Secure`, `HttpOnly` or `SameSite` | Posture | Medium | API8 |
| SEC-012 | API documentation public in production | Posture, safe check | Low | API9 |
| SEC-013 | Undocumented endpoint: traffic, but not in the OpenAPI file | Telemetry, OpenAPI | Low | API9 |
| SEC-014 | Technology revealed in headers such as `X-Powered-By` | Posture, safe check | Informational | API8 |

**Severity depends on context.** The same weakness is one level lower in Development and Staging.

**Wording is careful.** SEC-004 says "no rate limiting was observed", because a limiter may sit in a gateway we cannot see. Such findings ask the user to confirm.

**What a safe check may send.** At most 5 requests per scan, to the verified host only: GET on the health path, GET on a random path that should return 404, an OPTIONS request with a test origin, one plain HTTP request (only when the host uses HTTPS), and GET on `/docs`. No payloads, no credentials, no login attempts, no write methods, no redirects followed. Each host can turn safe checks off in the project settings.

**Where evidence comes from.** The plugin sends a configuration report 30 seconds after start and whenever something a rule looks at changes, at least once a day: the route table with the presence of body and query schemas, whether a route ever answered a request without credentials, the names of security plugins, counts of security headers, CORS and cookie *flags*. Never values, names of cookies or origins. A changed report starts a scan, at most every 10 minutes. Scans also run daily at 04:00 UTC, after an OpenAPI upload, and by hand.

**Declared public.** A write operation marked `security: []` in the OpenAPI document is reported as Informational: a login has to be public, and the declaration shows that someone decided so.

**Finding life cycle.** `OPEN` → `ACKNOWLEDGED` → `FIXED`. A user can also choose `ACCEPTED_RISK` or `FALSE_POSITIVE`, with a required reason. A fixed finding that returns is reopened, not duplicated. A finding becomes `FIXED` only when its rule ran and did not find it again, so a missing OpenAPI document or report never closes anything.

**Score, version 1**

```text
score = 100 − sum over rules with open or acknowledged findings of:
        base × (1 + 0.1 × (affected endpoints − 1)), multiplier at most 1.5

base: Critical 40 · High 20 · Medium 8 · Low 2 · Informational 0
Never below 0. Any live Critical finding limits the score to 49.
```

Example: one High finding on one endpoint and one Medium on three endpoints gives 100 − 20 − 8 × 1.2 = **70**.

The score is always shown with coverage ("11 of 14 checks ran"). An environment that was never scanned shows "not assessed". Accepted risks do not lower the score, but their number is shown next to it.

## 8.10 `detection`, `alerts` and `notifications`

| Rule type | Category | Default condition | Grouped by | Default |
| --- | --- | --- | --- | --- |
| `DOWNTIME` | Health | 2 failed uptime checks in a row | Environment | On |
| `ERROR_RATE` | Health | Over 5% for 5 min | Environment | On |
| `LATENCY_P95` | Health | Over 1,000 ms for 5 min | Environment | On |
| `VOLUME_CHANGE` | Health | The last full hour had less than 0.3 times the average of that hour over the last 7 days | Environment | Off |
| `CRITICAL_FINDING` | Security | Any open Critical finding; the alert lists them and closes when none is left | Environment | On from M5 |
| `HIGH_VOLUME` | Threat | Over 3 times the same hour's average over the last 7 days | Environment | On from M6 |
| `AUTH_FAILURES` | Threat | Over 20 responses with 401 or 403 in 5 min | Client, or environment if tracking is off | On from M6 |
| `CLIENT_ERROR_SPIKE` | Threat | 4xx over 40% for 5 min | Environment | On from M6 |
| `SERVER_ERROR_SPIKE` | Threat | 5xx over 3 times the last hour's rate | Endpoint | On from M6 |
| `LATENCY_JUMP` | Threat | P95 over 3 times the last hour's value | Endpoint | Off |
| `SENSITIVE_ENDPOINT_HITS` | Threat | Over 30 requests in 5 min to a marked endpoint | Client, or environment if tracking is off | On from M6 |
| `SUSPICIOUS_PATHS` | Threat | Over 10 known probe paths in 5 min | Client, or environment if tracking is off | On from M6 |
| `RATE_THRESHOLD` | Abuse | Over a limit the user sets | Client or consumer | Off until set |

These defaults are starting points chosen by judgement. They need tuning with real traffic. Rules that compare with the past stay silent until there are 7 days of data.

**Example of a reason:** *"Client 203.0.113.0/24 received 47 responses with status 401 on POST /login in 5 minutes (threshold 20). This can be a password guessing attempt, but also a client with an expired token."*

**Alert status:** `OPEN` → `ACKNOWLEDGED` → `RESOLVED`. Resolving can be manual or automatic.

**Abuse event log.** The requests behind an abuse alert are the raw events themselves, filtered by client or consumer. They are visible until raw retention ends. The alert keeps the totals and the masked IP, not the hash.

**Webhooks** are signed: `X-Sentinel-Signature: t=<time>,v1=<HMAC-SHA256 of time.body>`. The time lets receivers reject old copies.

## 8.11 `ai`

1. Load the evidence inside the tenant transaction.
2. Build the input from a **typed allow-list**: rule ID, severity, route pattern, header names and aggregated numbers. Free text goes in only as the user's own question, after a secret-pattern check.
3. Show and store exactly that input in `AIAnalysis.sanitizedInput`.
4. Call the provider with a fixed output schema, a token limit and a timeout.
5. Validate the output. Anything that does not fit is an error, not a partial answer.
6. Return it with `evidence` (from our database) and `explanation` (from the model) in **separate fields**. The UI shows them in separate boxes.

Route names and questions can contain hostile instructions, so they are passed as data and the model has **no tools**. The worst result of a prompt injection is a misleading paragraph, clearly labelled as AI text.

## 8.12 `reports`, `usage` and `admin`

Reports read rollups and findings, never raw events. CSV cells that begin with `=`, `+`, `-` or `@` are escaped, because spreadsheets would run them as formulas. Files are kept in PostgreSQL for 30 days, up to 5 MB. If that becomes too small, object storage replaces it behind the same interface.

`usage` counts per organization and day. At the event limit, ingestion answers 429 and the dashboard shows a banner.

The Super Admin sees totals and organization metadata, **not** tenant telemetry or findings. The role can only be given by a command on the server, never through the API.
