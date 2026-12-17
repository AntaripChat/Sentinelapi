# 13. Testing strategy

## 13.1 Principles

1. Test the dangerous things first: tenant isolation, permissions, secret handling, SDK failure.
2. Use a **real PostgreSQL and Redis** in integration tests. Row-level security, partitions and constraints cannot be tested with mocks.
3. Connect as `sentinel_app`, never as a superuser. A superuser skips row-level security, and the tests would pass while proving nothing.
4. Pass in the time instead of reading the clock, so window and retention tests are repeatable.

## 13.2 Tools

| Level | Tool | Runs |
| --- | --- | --- |
| Unit | Vitest | Every push |
| Integration | Vitest, Testcontainers, `fastify.inject` | Every push |
| Component | React Testing Library, axe | Every push |
| End to end | Playwright against Docker Compose | Every pull request |
| Load | k6 | By hand from M4, and before releases. Script in `scripts/load` |

## 13.3 Backend

| Area | What is proven |
| --- | --- |
| Authentication | Expired, altered and revoked tokens fail; refresh rotation; reuse revokes the session; two tabs at once are fine; reset ends all sessions |
| Authorization | A table of every role × permission, created from the permission list in code |
| Tenant isolation | See 13.4 |
| Validation | Unknown fields, wrong types, limits and bad cursors, for every route |
| Rate limiting | The limit holds across two server processes; counters expire |
| Ingestion | Duplicate batch, partly bad batch, late and future events, oversized and compressed bodies, full queue |
| Metrics | Merged histograms compared with exact percentiles; rollup run twice gives the same result; day boundaries in UTC |
| Retention | Only expired data is deleted; partitions are created ahead |
| SSRF | Every blocked address range, unusual IP notations, rebinding DNS server, redirects, slow and endless responses |
| Alerts | Threshold edges, minimum samples, one live alert, cooldown, recovery, crash between saving and sending |
| Security rules | Found, not found, cannot tell; same input always gives the same output |
| AI | Snapshot of the exact outgoing payload; bad output; timeout; opt-out |

## 13.4 Tenant isolation suite

The most important test in the project, and the gate between M3 and M4.

1. Create organizations A and B with one of everything.
2. Read the list of routes **from Fastify itself**.
3. For each tenant route, call it as a member of A with IDs from B. Expect 404 and no change in B's data.
4. Repeat with A's token and B's `X-Organization-Id`. Expect 404.
5. **A route with no case in the suite fails the build**, so a new route cannot be forgotten.
6. Run direct SQL as `sentinel_app` with no tenant set. Expect no rows from every tenant table.
7. Check that every table with `organizationId` has a policy and forced row-level security.
8. Run steps 3 and 4 a second time connected with a role that row-level security does not apply to. They must still pass, which proves that the application layer works by itself. Step 6 proves the same for the database layer.
9. Background jobs take the organization from our own database and use the same two layers. Tests run them as the normal app role.

## 13.5 SDK

| Area | What is proven |
| --- | --- |
| Installation | The packed file installs in an empty project on each supported Node.js version, as ESM and CommonJS, with types |
| Configuration | Missing key, bad URL, disabled, environment mismatch |
| Collection | Right route pattern, status and duration for success, error, 404, timeout and aborted requests |
| Redaction | Unique secrets are placed in the body, query, headers, cookies and URL; the **raw bytes sent** are searched for each one |
| Failure | Server down, slow, returning 500 or 503, DNS failure: host responses are unchanged and memory stays bounded |
| Overhead | Benchmark with and without the SDK |
| Contract | Real SDK output is checked against the server's Zod schema |

## 13.6 Frontend

| Area | What is proven |
| --- | --- |
| Components | Loading, empty, error, no-permission and data states |
| Forms | Validation messages, keyboard use, server errors shown on the right field |
| Auth flow | Silent refresh, expiry during use, logout in all tabs |
| Dashboard | Filters change the URL and the request; gaps are drawn as gaps; numbers equal the API response |
| Accessibility | axe on every page in both themes, plus a manual keyboard check |

**End-to-end paths:** sign up to first event; find, fix and close a weakness; downtime to email to recovery; invite a Viewer who cannot change anything.

## 13.7 Build and deployment

Docker images build and run as a non-root user. Migrations run on an empty database and on a copy of the previous version. Compose reaches "healthy". The container starts without development dependencies.

## 13.8 Coverage

No single percentage target, because it rewards easy tests. Two areas are strict: every security rule and every permission must have tests. Elsewhere, coverage is reported so that drops are visible. A failing or unstable test is fixed or removed with a written reason, never ignored.
