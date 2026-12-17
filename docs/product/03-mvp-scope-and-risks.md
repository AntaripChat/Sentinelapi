# 3. MVP scope and technical risks

## 3.1 What the MVP is

> A Fastify developer installs one package and, within minutes, sees their endpoints, how healthy they are, what is misconfigured, and gets an email when something breaks.

The MVP is milestones **M2 to M6**. Milestones M7 (AI) and M8 (reports) complete v1.0. M4 ends with a usable **alpha**, so real feedback arrives before the security engine is built.

| Area | In the MVP | Later |
| --- | --- | --- |
| SDK | Node.js with Fastify 5 | Express, NestJS, other languages |
| Roles | One role per person per organization | Different roles per project |
| Metrics | Rollups per minute, hour and day | Custom dashboards, tracing |
| Security | 14 deterministic rules | Custom rules, CI integration |
| Active checks | Harmless GET and OPTIONS on verified hosts | None planned |
| Threat detection | Threshold rules | Statistical or learned baselines |
| Rate limiting | **Detect and alert** on customer traffic | Optional blocking in the SDK |
| Alerts | In-app, email, webhook | Slack, Teams, on-call tools |
| Plans | Metering and limits | Payment processing |
| AI and reports | Not in the MVP | M7 and M8 |

### Two places where the plan narrows the request

1. **Rate limiting watches; it does not block.** Blocking would put SentinelAPI in the path of customer traffic, so our bug could cause their outage. The product reports the pattern and the customer's own limiter acts. SentinelAPI's *own* endpoints are, of course, strictly rate limited.
2. **Team permissions are per organization first.** Per-project overrides multiply the authorization cases to test. They can be added later without changing existing data.

## 3.2 Technical risks

Likelihood and impact are judgements, not measurements.

| ID | Risk | Likelihood | Impact | Response |
| --- | --- | --- | --- | --- |
| R-01 | One tenant sees another's data | Medium | Critical | Two independent layers: scoped queries and PostgreSQL row-level security. An isolation suite covers every route. M4 cannot start until it passes |
| R-02 | The SDK slows or crashes a customer's API | Medium | Critical | Work happens after the response is sent; bounded memory; every hook guarded; failure tests |
| R-03 | The SDK captures a secret | Medium | Critical | Allow-list, not block-list. Planted-secret tests check the actual bytes sent |
| R-04 | Event volume outgrows one PostgreSQL server | Medium | High | Daily partitions, short raw retention, rollups. Measured triggers for scaling are in [architecture 4.8](../architecture/04-architecture.md#48-scaling-path) |
| R-05 | Our outbound requests are abused to reach internal systems (SSRF) | Medium | Critical | One guarded HTTP client for uptime, checks and webhooks; ownership proof; connection pinned to the validated IP |
| R-06 | Too many false positives | High | High | Wording such as "not observed"; evidence on every finding; minimum sample sizes; a "false positive" status that is measured |
| R-07 | Alert noise | High | Medium | One live alert per rule and group, cooldown, separate recovery condition |
| R-08 | The security score gives false confidence | Medium | High | Coverage shown beside the score; published formula; explicit list of what cannot be checked |
| R-09 | AI sends sensitive data out, or states guesses as fact | Medium | High | Opt-in, typed allow-list of fields, stored copy of what was sent, output separated from evidence |
| R-10 | Prisma 8 becomes the standard mid-project | High | Medium | Stay on 7.10, keep custom SQL in migrations, decide again after M6 |
| R-11 | Unbounded route names fill the database | Medium | Medium | Route patterns only; limit of 1,000 endpoints per environment, then one `__other__` bucket |
| R-12 | Redis loses queued events in a crash | Low | Medium | Append-only persistence (about one second at risk), idempotent batches. Documented as "at most a short gap", not "no loss" |
| R-13 | The scope is too big for one developer | High | High | Each milestone ships something usable; M7 and M8 can be dropped without breaking the rest |
| R-14 | The name conflicts with an existing product | Medium | Medium | See [research 2.6](02-competitor-research.md#26-the-name-needs-a-decision) |

## 3.3 What was tested during planning

To avoid planning on assumptions, the riskiest database ideas were run on a temporary PostgreSQL 17 container with Prisma 7.10.1. No project code was created, and the container was deleted afterwards.

| Question | Result |
| --- | --- |
| Does the proposed schema pass `prisma validate`? | Yes |
| Can Prisma live with a partitioned table, partitions added at runtime and hand-written indexes? | Yes. Partitions sit in a separate schema and the drift check was empty |
| Does row-level security block cross-tenant access? | Yes. Without a tenant set: 0 rows. Cross-tenant update: 0 rows. Cross-tenant insert: rejected |
| Can an environment be attached to another tenant's project? | No. The composite foreign key rejects it |
| Can the app role delete audit entries? | No. Permission denied |
| How large is a raw event? | About 325 bytes including indexes (1 million synthetic rows) |
| How accurate is P95 from a histogram? | A hand-picked 20-bucket design was up to **74%** wrong, so it was dropped. 48 logarithmic buckets: 0.9% median error, 5.7% worst case over 400 synthetic distributions |

These results are from synthetic data on a laptop. They show that the design works, not how it performs in production.
