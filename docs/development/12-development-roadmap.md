# 12. Development milestones

Sizes are relative (S, M, L), not dates. Each milestone ends with something that runs, and starts only after you approve the one before.

## 12.1 Overview

```mermaid
flowchart LR
  M1["M1 Planning"] --> M2["M2 Foundation"]
  M2 --> M3["M3 Auth and tenancy"]
  M3 -->|"isolation suite must pass"| M4["M4 Monitoring: alpha"]
  M4 --> M5["M5 Security engine"]
  M5 --> M6["M6 Threat detection: MVP"]
  M6 --> M7["M7 AI assistant"]
  M7 --> M8["M8 Reports: v1.0"]
```

| Milestone | Size | Requirements | You will learn |
| --- | --- | --- | --- |
| M1 Planning | S | All, on paper | System design, threat modelling |
| M2 Foundation | M | None directly | Monorepos, Docker, CI, migrations |
| M3 Auth and tenancy | L | FR-01 to FR-09 | Sessions, RBAC, row-level security |
| M4 Monitoring | L | FR-10 to FR-16 | Queues, idempotency, time-series data |
| M5 Security engine | M | FR-18 to FR-21 | Rule engines, OpenAPI, SSRF defence |
| M6 Threat detection | M | FR-17, FR-22, FR-23 | Baselines, reducing alert noise |
| M7 AI assistant | M | FR-24, FR-25 | Structured output, prompt injection |
| M8 Reports and final hardening | M | FR-26, FR-27 | File generation, load tests, operations |

## 12.2 M1: Research and planning

**Done when** the 14 documents are written, consistent, and you have approved them.

## 12.3 M2: Foundation

- pnpm monorepo, strict TypeScript, ESLint with module boundary rules
- Docker Compose with PostgreSQL, Redis and Mailpit (a local inbox for test emails)
- Fastify in three modes: settings validation, request IDs, error format, health checks, secure headers, OpenAPI
- First migrations: the full schema plus the hand-written SQL. Confirm that partitions cause no drift in `migrate dev`, not only in the diff command tested during planning
- Next.js shell: theme, layout, landing page
- CI: lint, types, tests, build, migration check, dependency and secret scan
- CONTRIBUTING, SECURITY and CHANGELOG files
- The worker already creates event partitions on a schedule, so it has a real job to run

**Done when** a fresh clone starts with one documented command, CI is green, and a deliberate type error makes CI fail.

## 12.4 M3: Authentication and multi-tenancy

Order: audit → auth → organizations → row-level security and tenant context → projects → API keys → pages.

**Done when**

- Register, verify, log in, refresh, log out and reset work in the browser
- The **tenant isolation suite** passes for every tenant route, and a route missing from it fails the build
- With the application filter deliberately removed in a test, row-level security alone still blocks access
- Every role and permission pair in [API 10.2](../api/10-api-specification.md#102-roles-and-permissions) is tested

**Status: passed on 17 December 2026.** M4 may start.

## 12.5 M4: Monitoring engine (alpha)

This is the largest milestone, so it has three parts:

| Part | Content |
| --- | --- |
| 4a Collect | SDK, ingestion, batch processing, rollups, retention, `examples/fastify-demo` |
| 4b Show | Metrics API, project dashboard, monitoring and endpoint pages, filters |
| 4c React | Target verification, `SafeHttpClient`, uptime, health rules, in-app and email alerts |

**Done when**

- The demo app's requests appear in the dashboard with correct totals
- Sending the same batch twice counts once
- Stopping Redis, PostgreSQL or SentinelAPI does not disturb the demo app
- Planted secrets never appear in what the SDK sends
- Stopping the demo app produces a downtime email, and starting it resolves the alert
- The first load test is recorded, and the targets in [PRD 1.5](../product/01-product-requirements.md#15-non-functional-requirements) are corrected to match reality

**Status: done on 17 December 2026.** The SDK is ready but not published to npm, which needs a decision about the name and the npm scope.

## 12.6 M5: Security engine

- SDK posture reports, OpenAPI upload, 14 rules, safe checks
- Scans, findings, score, coverage, findings pages
- `CRITICAL_FINDING` alerts

**Done when** every rule has tests for "found", "not found" and "cannot tell"; the demo app's deliberate weaknesses are all found; a corrected version of it gives no findings above Informational; and fixing one closes its finding on the next scan.

**Status: done on 18 December 2026.** The demo started with 13 findings (score 67, 11 of 14 checks run); after the fixes, two Informational ones remained and the score was 100. Rules SEC-001, SEC-005 and SEC-012 need HTTPS or production, so the local demo cannot show them; tests cover them.

## 12.7 M6: Threat detection (MVP complete)

- Threat and abuse rules, optional client and consumer tracking, rule editor
- Threat page, signed webhooks

**Done when** replayed traffic patterns trigger the right alert exactly once; normal traffic with a gradual daily peak triggers none; every alert states its reason; and webhook SSRF tests pass.

## 12.8 M7: AI assistant

- Provider interface, OpenAI and fake providers, three analysis kinds, opt-in, token limits
- AI panels that show what was sent

**Done when** a test proves that only allow-listed fields can leave; injection attempts in route names change nothing except text; invalid model output becomes an error; and everything works with AI turned off.

## 12.9 M8: Reports and finalization

- Five reports in PDF and CSV, monthly schedule, plan limits, Super Admin page
- Load, accessibility and security reviews; backup **restore** exercise; production deployment guide

**Done when** report numbers equal dashboard numbers, a backup has really been restored, and no Critical or High issue is open.

## 12.10 How each feature is built

Objective → architecture → folders → database → backend → frontend → validation and security → tests → run and verify → update docs.

A feature is finished only when types, lint and tests pass, its permissions and isolation cases exist, errors and empty states are handled, and the docs match. Anything partial is described as partial.

## 12.11 If time runs short

Drop in this order: M8 scheduled reports, M7 completely, M6 consumer tracking. Never drop the M3 isolation suite or the M4 failure tests.
