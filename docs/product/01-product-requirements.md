# 1. Product requirements

**SentinelAPI: Secure Your APIs. Monitor Everything.**
Status: proposed, waiting for approval.

## 1.1 The problem

A small backend team usually ships an API with no security review and little monitoring. The tools that cover both are either priced per host and aimed at larger companies, or they do only one half: monitoring without security findings, or security scanning without live traffic. [The research](02-competitor-research.md) has the evidence.

SentinelAPI answers four questions in one place:

1. Is my API healthy right now?
2. Which endpoints are slow or failing?
3. What is misconfigured, what is the evidence, and how do I fix it?
4. Is something unusual happening, and why does the tool think so?

## 1.2 Who it is for

| User | Main need | What they use first |
| --- | --- | --- |
| Individual developer | Know that a side project is up and not obviously insecure | SDK, health page, findings |
| Backend team | Find slow or failing endpoints and fix them | Endpoint analytics, alerts |
| Startup | Basic security hygiene without a security hire | Security score, remediation |
| SaaS company | Separate environments, roles, audit trail | RBAC, audit log, reports |
| Agency | Many client APIs, kept strictly apart | Multiple organizations, reports |

The **first target user** is a developer or small team running a Node.js API on Fastify. Every choice in the MVP is made for them.

## 1.3 Principles

1. **Evidence first.** Every finding and alert shows what was observed. If a check could not run, the UI says "not assessed"; it never implies "safe".
2. **Unusual is not the same as an attack.** Alert text describes the pattern and the threshold it crossed.
3. **Collect as little as possible.** No bodies, no header values that can hold secrets, no query strings.
4. **Never harm the customer's API.** The SDK fails silently and drops data before it slows a request.
5. **Only test what the customer controls.** Active checks need proof of ownership, and are harmless GET or OPTIONS requests.
6. **Rules detect, AI explains.** AI text is always labelled and never creates, closes or scores a finding.

## 1.4 Functional requirements

The milestone column refers to the [roadmap](../development/12-development-roadmap.md). MVP means M2 to M6.

| ID | Requirement | Milestone |
| --- | --- | --- |
| **Auth** | | |
| FR-01 | Register, verify email, log in, log out, reset password | M3 |
| FR-02 | Argon2id password hashing; short access tokens; rotating refresh tokens; list and revoke sessions | M3 |
| FR-03 | Roles: Owner, Admin, Developer, Viewer per organization; Super Admin for the platform | M3 |
| FR-04 | Login rate limiting and brute-force protection | M3 |
| **Organizations and projects** | | |
| FR-05 | Create organizations, invite members, change roles, transfer ownership | M3 |
| FR-06 | Multiple projects, each with Development, Staging and Production environments | M3 |
| FR-07 | API keys per environment: create, show once, revoke, stored hashed | M3 |
| FR-08 | Strict tenant isolation, proven by automated tests | M3 |
| FR-09 | Audit log of sensitive actions | M3 |
| **Monitoring** | | |
| FR-10 | `@sentinelapi/node` Fastify plugin with redaction and failure handling | M4 |
| FR-11 | Ingestion that is authenticated, idempotent and protected by backpressure | M4 |
| FR-12 | Requests, success and failure counts, average, P95, P99, error rate, volume over time, per endpoint and environment | M4 |
| FR-13 | Uptime checks against verified targets | M4 |
| FR-14 | Dashboard filters: date, organization, project, environment, endpoint | M4 |
| **Alerts** | | |
| FR-15 | Health rules: downtime, error rate, latency, volume change | M4 |
| FR-16 | In-app and email delivery, preferences, history, acknowledge, resolve | M4 |
| FR-17 | Signed webhook delivery | M6 |
| **Security engine** | | |
| FR-18 | Passive, configuration, OpenAPI and authorized safe checks (14 rules) | M5 |
| FR-19 | Findings with severity, evidence, impact, remediation, status and history | M5 |
| FR-20 | Security score with a published formula and coverage | M5 |
| FR-21 | Alert on new critical findings | M5 |
| **Threat detection and abuse** | | |
| FR-22 | Rules for high volume, auth failures, 4xx and 5xx spikes, latency jumps, sensitive endpoints, suspicious paths | M6 |
| FR-23 | Thresholds per client IP and per consumer, with masked IPs and short retention | M6 |
| **AI assistant** | | |
| FR-24 | Explain a finding, analyse a project, answer project questions | M7 |
| FR-25 | Opt-in per organization; the user can see exactly what was sent | M7 |
| **Reports** | | |
| FR-26 | Health, security assessment, performance, vulnerability summary and monthly reports as PDF and CSV | M8 |
| FR-27 | Usage metering and plan limits (no payment processing) | M8 |

## 1.5 Non-functional requirements

Measured for the first time in M4, on a laptop. Details are in [load test results](../development/15-load-test-results.md).

| ID | Area | Target | Measured in M4 |
| --- | --- | --- | --- |
| NFR-01 | SDK overhead | Under 1 ms added at P99 on the request path | 0.003 ms |
| NFR-02 | SDK safety | If SentinelAPI is down, the host API shows no errors and memory stays bounded | Met: 1,360 requests during three outages, no error, none lost |
| NFR-03 | Ingestion | Accept 1,000 events/s on one ingest process, P95 response under 100 ms | 4,000 events/s at 4 ms; the limit was not reached |
| NFR-04 | Freshness | Events visible in the dashboard within 60 s at P95 | By design at most about 40 s: 5 s in the SDK, then a refresh every 30 s |
| NFR-05 | Dashboard | Metric queries for a 24-hour range under 300 ms at P95 | 90 ms with 50 busy endpoints |
| NFR-06 | Isolation | Zero cross-tenant reads or writes in the isolation suite, on every build | Met |
| NFR-07 | Percentiles | P95 and P99 within 10% of the exact value for typical traffic | Met, checked by a test |
| NFR-08 | Accessibility | WCAG 2.2 AA for forms, navigation and charts (charts also have a table view) | Partly: automatic checks pass, a full manual review follows in M8 |

## 1.6 Definitions

Used the same way in the database, the API and the UI.

| Term | Definition |
| --- | --- |
| Successful request | Status below 400 |
| Client error | Status 400 to 499. Shown separately, **not** part of the error rate |
| Failed request | Status 500 or above, or aborted before a response was sent |
| Error rate | Failed requests ÷ total requests |
| P95 latency | 95% of requests were at least this fast. Estimated from a histogram |
| Uptime | Successful uptime checks ÷ all completed checks in the period. Shown only for verified targets |
| Security score | 0 to 100, from open findings. See [module 8.9](../architecture/08-backend-modules.md#89-security) |
| Client | The caller of the customer's API, identified by a keyed hash of its IP address |
| Consumer | An identity the customer chooses to supply, such as their own customer's API key ID. Also hashed |

Client errors stay out of the error rate because a 404 from a mistyped URL says nothing about the API's health. Spikes of 4xx have their own rule.

## 1.7 Success measures

- A new user gets from sign-up to the first event in the dashboard in under 10 minutes.
- At least one useful finding appears in the first hour for an API with a known misconfiguration.
- Fewer than 1 in 5 findings are marked "false positive".
- Zero tenant isolation defects reach production.

## 1.8 Out of scope

Blocking traffic (WAF or gateway), penetration testing, request replay, body capture, distributed tracing, log storage, SDKs for other languages, payment processing, SSO/SAML, and machine-learning anomaly detection.
