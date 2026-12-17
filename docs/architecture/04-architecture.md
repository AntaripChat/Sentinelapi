# 4. System architecture

Diagrams are in [05-architecture-diagram.md](05-architecture-diagram.md).

## 4.1 The shape in one paragraph

SentinelAPI is a **modular monolith**: one backend codebase, one database, one Docker image. That image starts in one of three modes. `api` serves the dashboard, `ingest` receives telemetry from SDKs, and `worker` runs background jobs. A Next.js app is the frontend, and Nginx sits in front of everything. PostgreSQL stores all lasting data. Redis holds queues, counters and short-lived cache.

## 4.2 Key decisions

Each decision has the reason, what was rejected, and what it costs.

### D-01 Modular monolith with three process modes

**Why.** Microservices solve a team-size problem: many teams releasing independently. One developer would pay the costs (network failures, versioned internal APIs, many deployments) and get none of the benefit. But dashboard and ingestion traffic behave very differently, so they must not share a process: a burst of telemetry should never freeze someone's dashboard.

**How.** The same code has three entry points, `server-api.ts`, `server-ingest.ts` and `worker.ts`. Each registers only the modules it needs.

**Cost.** All three deploy together. Module boundaries rely on lint rules and discipline.

### D-02 Queue first, then write

**Why.** If the ingest endpoint wrote straight to PostgreSQL, a slow database would make every customer's SDK wait. Instead it checks the key and the payload, puts one job per batch on a queue, and answers `202 Accepted`. Workers write at a pace the database can handle.

**Backpressure.** A queue only moves the problem unless it has a limit. When too many jobs are waiting, ingestion answers `503` with `Retry-After`. The SDK waits, keeps a bounded buffer, then drops the oldest events and reports how many. Losing some telemetry is acceptable; hurting the customer's API is not.

### D-03 Safe retries

**Why.** If the network fails after we accepted a batch, the SDK cannot know, so it sends the batch again. Without protection every count would double.

**How.** The SDK gives each batch a `batchId`. The worker inserts it into `IngestionBatch` **in the same transaction** as the events and the counters. If the row already exists, the batch is skipped. The effect is "exactly once", even though delivery is "at least once".

### D-04 Histograms instead of stored percentiles

**Why.** Percentiles cannot be averaged. If one minute has P95 = 100 ms and the next has 900 ms, the P95 for both is *not* 500 ms; it depends on how many requests each minute had.

**How.** Each metric row stores how many requests fell in each of 48 latency ranges. Counts can be added, so any endpoints and any time range can be merged, and the percentile is calculated at the end. Each range is 25% wider than the one before, so the error is small at both 5 ms and 5 s.

**Cost.** Percentiles are estimates. In tests the median error was about 1% and the worst 7%. Histograms are added up with 48 built-in sums instead of a custom database function, which was 20 times slower.

### D-05 Tenant isolation in two layers

**Why.** "Remember to add `WHERE organizationId = ...`" works until someone forgets once.

**Layer 1, application.** Tenant queries run through `withTenant`, which takes a `TenantContext`. That object can only be made from a checked membership. `withTenant` adds the organization to every query by itself and refuses rows or operations it cannot check, so nobody has to remember the filter.

**Layer 2, database.** PostgreSQL row-level security (RLS) adds the filter itself. Each request runs in a transaction that first sets `app.org_id`. If nothing is set, queries return **nothing**, so a mistake hides data instead of leaking it. The isolation suite runs once with both layers, once with only layer 1 and once with only layer 2. Composite foreign keys also stop a row from pointing at another tenant's parent.

**Cost.** Every tenant query runs in a short transaction, and two database roles are needed. Details are in [database 7.5](07-database.md#75-tenant-isolation).

### D-06 The browser keeps the access token in memory

**Why.** Tokens in `localStorage` can be read by any script that gets onto the page. Cookies alone bring CSRF risk to every endpoint.

**How.** The access token lasts 10 minutes and lives only in JavaScript memory. The refresh token is an `HttpOnly`, `Secure`, `SameSite=Strict` cookie, sent only to `/api/v1/auth`. After a page reload, the app calls `/auth/refresh`. Web and API share one domain through Nginx, so the dashboard needs no CORS at all.

**Cost.** Dashboard data is fetched in the browser, not during server rendering. That is fine behind a login.

### D-07 Roles are never stored in the token

**Why.** If the role were inside the JWT, a removed admin would stay an admin until it expired.

**How.** The token carries only the user ID and session ID. Session and role are read from PostgreSQL on every request. Both are lookups by a unique key, so this is fast, and a change takes effect on the very next request. A cache is added only if measurements in M4 show a need.

### D-08 One guarded path for all outbound requests

Webhooks, uptime checks and safe security checks all make our server call an address a customer typed in. That is exactly how SSRF attacks work. One `SafeHttpClient` is the only code allowed to do it. Its rules are in the [threat model](../security/11-threat-model.md#114-ssrf-controls).

### D-09 Notifications use the database as an outbox

**Why.** Saving an alert (PostgreSQL) and queueing an email (Redis) cannot be one transaction. A crash between them would lose the email.

**How.** The alert and its `PENDING` notification rows are saved together. The job is queued after that. A sweeper re-queues anything still `PENDING` after a minute.

### D-10 AI sits behind a small interface

`AiProvider` has one method: take a typed input and return validated structured output. OpenAI is the first implementation and a fake one is used in tests. The model name is configuration, not code. AI runs only in workers, so a slow provider never blocks the dashboard.

## 4.3 Stack and versions

Your stack is kept. The only changes are version pins, each for a stated reason.

| Part | Choice | Note |
| --- | --- | --- |
| Runtime | Node.js 24 LTS | Includes Argon2id, so no native add-on is needed for passwords |
| Language | **TypeScript 6.0, not 7** | `typescript-eslint` supports only versions below 6.1 today |
| API | Fastify 5, `fastify-type-provider-zod`, `@fastify/swagger` | Zod schemas validate, type and document each route |
| ORM | **Prisma 7.10, not 8** | Prisma 8 is a release candidate |
| Database | PostgreSQL 17 | Design tested on it |
| Queue and cache | Redis 7, BullMQ 6 | |
| Frontend | Next.js 16, React 19, Tailwind 4, Recharts 3, TanStack Query, React Hook Form, Zod 4 | |
| Tests | Vitest, Testcontainers, Playwright, k6 | |
| Monorepo | pnpm 12 workspaces | No Turborepo until builds are slow enough to need it |
| Logs | Pino (built into Fastify) | JSON with a request ID |
| PDF | PDFKit | Avoids shipping a whole browser just to make PDFs. Confirm with a small trial in M8 |

Newer BullMQ versions can also use PostgreSQL instead of Redis. Redis is kept because it is also needed for shared rate-limit counters and cache.

## 4.4 Repository layout

```text
sentinelapi/
├── apps/
│   ├── web/                 Next.js dashboard and landing page
│   └── api/                 Fastify; modes: api, ingest, worker
│       └── src/
│           ├── modules/     one folder per module (see document 8)
│           ├── platform/    auth guard, tenant context, errors, queues, SafeHttpClient
│           ├── server-api.ts
│           ├── server-ingest.ts
│           └── worker.ts
├── packages/
│   ├── database/            Prisma schema, migrations, tenant and system clients
│   ├── shared/              Zod contracts shared by api and web
│   ├── sdk-node/            @sentinelapi/node
│   ├── security-engine/     pure rule functions: no database, no network
│   └── config/              shared TypeScript and ESLint settings
├── examples/fastify-demo/   small API with deliberate weaknesses, used in tests and demos
├── infrastructure/{docker,nginx}/
├── docs/
├── scripts/
├── .github/workflows/
└── docker-compose.yml
```

`examples/fastify-demo` is the one addition to your planned layout. It gives the SDK and the security engine something real to run against without using mock data in the product.

`security-engine` is added in M5, when it has content.

## 4.5 How the main flows work

**Telemetry.** The SDK records each response in memory. Every 5 seconds, or at 500 events, it sends one compressed batch. `ingest` checks the API key (cached for 60 seconds), validates the payload, queues it and returns 202. A worker saves the events and updates the per-minute metrics in one transaction. Hourly and daily rows are calculated from the minute rows.

**Security scan.** A scan is started by a user, a schedule, a new OpenAPI file or a changed SDK report. The worker gathers evidence and passes it to `security-engine`, which returns findings. The worker matches them by fingerprint: new problems are created, known ones updated, and ones that are gone are marked `FIXED`. A finding is only marked fixed if its check actually ran.

**Alert.** Every minute a worker evaluates the rules of environments with recent data. If a threshold is crossed and there are enough samples, it opens an alert with a plain-language reason. Repeated triggers update the same alert. It resolves by itself after the value has stayed below 80% of the threshold for three checks, or after two successful uptime checks.

## 4.6 Request tracing and logging

Each request gets an `X-Request-Id`, which appears in every log line, in error responses, in queued jobs and in audit entries. One ID therefore follows an action from the browser to the background job. Logs never contain tokens, cookies, bodies, emails or full IP addresses. OpenTelemetry can be added later; it is not needed to run a single codebase.

## 4.7 What happens when something fails

| Failure | Behaviour |
| --- | --- |
| Redis down | Ingestion returns 503 at once and SDKs buffer. The dashboard still reads from PostgreSQL. Login **refuses** requests, because brute-force counters are unavailable |
| PostgreSQL down | The dashboard shows an error. Ingestion keeps accepting keys it has seen in the last minute; otherwise SDKs retry. Batches wait in Redis up to the limit |
| Worker down | Data arrives late; nothing is lost while the queue has room. Queue age raises an operator alert |
| AI provider down | Only AI features fail, with a clear message. Findings are unaffected |
| Email provider down | Retries with increasing delays; then marked `FAILED` and visible in alert history |
| SentinelAPI fully down | Customer APIs keep working; the SDK drops old events and reports the number later |

## 4.8 Scaling path

Move one step at a time, only when the measurement says so.

| Step | Do this | When |
| --- | --- | --- |
| 1 | Run more `ingest` and `worker` containers (both are stateless) | CPU above 70%, or jobs wait more than 30 s |
| 2 | Separate Redis servers for queue and cache | Cache memory competes with the queue |
| 3 | Connection pooler, then a read replica for dashboard queries | Connections near the limit, or NFR-05 missed |
| 4 | Partition `EndpointMetric` too | Cleanup jobs take longer than their window |
| 5 | Move raw events to a column store such as ClickHouse | Raw data above roughly 500 GB, or detection queries above 1 s |

Step 5 touches only the event writer and reader, because all other features use the rollups. The 500 GB figure is a planning guess, to be replaced by measurements.
