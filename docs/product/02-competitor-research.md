# 2. Competitor and feature research

Pages were opened on 17 December 2026 unless noted. Prices and plans change, so check them again before quoting them. Vendor pages describe their own products favourably; nothing here was tested hands-on.

## 2.1 Summary

| Product | What it does well | Where it leaves room | Entry price seen |
| --- | --- | --- | --- |
| **Sentry** | Errors, tracing, uptime checks, strong data scrubbing | Built around application errors. The pages read describe no API security posture or score | Free for one user; Team $29/month [S1] |
| **Datadog** | Closest to the full idea: API inventory, findings, AI-generated fixes, plus all of observability | Priced per host and per product; a broad platform to learn | APM $31 and App and API Protection $31, each per host per month on the lowest listed rate [S2] |
| **Postman** | API testing and scheduled monitors | Monitors send test requests. Insights, which watches real traffic, is an Enterprise feature [S3][S4] | Per user per month [S5] |
| **Treblle** | API observability, documentation, governance, Fastify support | API Security is listed from the Growth plan (custom price), not in Core [S6] | Core $233/month billed yearly |
| **Apitally** | Very simple setup, per-endpoint and per-consumer analytics, alerts, Fastify support | Site and pricing list no security findings [S7][S8] | $9/month, no free plan |
| **Moesif** | Product analytics and usage-based billing for APIs | Focus is monetization and customer usage | Free plan and 14-day trial [S9] |
| **42Crunch** | Static OpenAPI audit: over 200 checks and a 0 to 100 score | Audits the contract, so quality depends on having a good OpenAPI file [S10] | Not confirmed from the vendor |
| **StackHawk** | Tests a running app during development, now aimed at AI coding agents | Finds problems before release; not a production monitor | $10/user/month [S11] |

## 2.2 What each one teaches us

**Datadog.** The inventory shows authentication status, exposure, sensitive data and findings per endpoint. It also names two useful ideas: *shadow* endpoints (traffic but no documentation) and *orphan* endpoints (documented but no traffic) [S12]. The findings flow is Validate, Investigate, Fix, Track [S13]. We adopt the inventory idea and a simpler version of that flow.

**Sentry.** Scrubbing is on by default and also happens inside the SDK [S14]. We go further: the SDK never reads the sensitive fields, so there is nothing to scrub. Uptime monitoring with a fixed choice of intervals and a timeout is a good model for ours [S15].

**Apitally.** The nearest match for our monitoring half, and the bar for setup. It installs in a few lines, masks common sensitive fields automatically [S16], and offers uptime through both SDK heartbeats and synthetic checks [S7]. We should not expect to beat it on monitoring alone.

**Treblle.** Its Fastify integration sends requests and responses, including bodies, with keyword masking [S17]. Masking by keyword misses secrets in unexpected fields. Not collecting bodies at all is a clear difference we can explain in one sentence.

**42Crunch.** Issues have a stable fingerprint across audits, so a fix can be tracked [S10]. We use the same idea. The score is explainable because points are deducted per issue; ours will be too.

## 2.3 The gap

| Capability | Sentry | Datadog | Postman | Treblle | Apitally | 42Crunch | SentinelAPI (plan) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Per-endpoint production metrics | Yes | Yes | Enterprise | Yes | Yes | No | Yes |
| Security findings on live API configuration | Not found | Yes | Partly, through tests | Higher plans | Not found | Contract only | Yes |
| Affordable for one developer | Yes | Per host | Yes | No | Yes | Not confirmed | Goal |
| No request bodies collected by default | Not checked | Not checked | Not checked | No | Yes, logging is optional | Not applicable | Yes |

"Not found" means the pages read did not mention it. It does not prove the feature is missing.

**Our position:** Datadog-style API posture and monitoring together, for a small Node.js team, with setup as simple as Apitally and a stricter privacy default.

**The technical edge** is the Fastify plugin. Because it runs inside the app, it can read the route table and see which routes accept a body but have no validation schema. External scanners cannot see that, and it needs no scanning at all.

**An honest limit.** Datadog already covers this ground, and Apitally could add findings. The realistic advantage is focus and clarity for one kind of user, not a feature nobody else could build.

## 2.4 OWASP API Security Top 10 (2023) review

Risk descriptions follow the official list [S18]. The important column is the last one: several top risks **cannot** be detected reliably from outside the business logic, and the product must say so.

| Risk | What it means | What SentinelAPI can honestly do |
| --- | --- | --- |
| API1 Broken object level authorization | Reading another user's record by changing an ID | **Cannot detect.** The score page states this. We prevent it in our own product with two isolation layers |
| API2 Broken authentication | Weak or missing login and token handling | Partial: operations with no declared security, weak schemes, spikes of 401 and 403 |
| API3 Broken object property level authorization | Returning or accepting fields the caller should not touch | Partial: flags routes with no input schema |
| API4 Unrestricted resource consumption | No limits on requests, size or cost | Partial: "no rate limiting observed", volume rules |
| API5 Broken function level authorization | Ordinary users reaching admin functions | Partial: write operations with no declared security, sensitive endpoint alerts |
| API6 Unrestricted access to sensitive business flows | Automated abuse such as bulk buying | Indirect: the customer marks sensitive endpoints and sets thresholds |
| API7 Server side request forgery | Making the server call an attacker's URL | Cannot detect in customer APIs. **We are exposed to it ourselves** through webhooks and uptime checks; see the [threat model](../security/11-threat-model.md) |
| API8 Security misconfiguration | Missing headers, permissive CORS, leaked errors | **Strong coverage**: the core of the engine |
| API9 Improper inventory management | Forgotten or undocumented endpoints | **Strong coverage**: live inventory compared with the OpenAPI file |
| API10 Unsafe consumption of APIs | Trusting third-party APIs too much | Cannot detect: outbound calls are not observed |

## 2.5 Facts that changed the technical plan

| Finding | Effect |
| --- | --- |
| Prisma 8 is still a release candidate, and each one may break the last. npm's `latest` tag already points at it. Prisma 7 is maintained until 18 months after 8.0 ships [S19] | Pin **Prisma 7.10**. A plain `npm install prisma` would install the wrong version |
| `typescript-eslint` accepts TypeScript below 6.1 only, while npm's latest is 7.0 [S20] | Pin **TypeScript 6.0** until lint tooling catches up |
| PostgreSQL unique keys on partitioned tables must include the partition key [S21] | The raw event key is `(occurredAt, id)`, and duplicates are caught per batch instead |
| Table owners skip row-level security unless it is forced, and superusers always skip it [S22] | The app connects with a separate, non-owner role |
| BullMQ needs Redis with the `noeviction` policy, and producers should fail fast when Redis is down [S23][S24] | Queue and cache get separate connection settings; ingestion returns 503 quickly |
| OpenAI API data is not used for training by default, but abuse logs may keep it for up to 30 days [S25] | AI is opt-in, inputs are minimised, and this is disclosed |
| DNS rebinding defeats a check-then-connect URL filter [S26] | Outbound requests connect to the exact IP that was validated |

## 2.6 The name needs a decision

Cequence Security uses **API Sentinel** for an API security and monitoring product [S27], which is the same field. Web search also listed a product called "Sentinel API" on Product Hunt; that page refused to load, so it was not verified. The npm packages `sentinelapi` and `@sentinelapi/node` did not exist when checked, but that does not prove the `@sentinelapi` scope can be registered.

This is fine for a learning or portfolio project. Before any commercial launch, do a proper trademark search or choose another name.

## 2.7 Sources

All opened on 17 December 2026.

- [S1] Sentry pricing: <https://sentry.io/pricing/>
- [S2] Datadog price list: <https://www.datadoghq.com/pricing/list/>
- [S3] Postman Monitors: <https://learning.postman.com/docs/monitoring-your-api/intro-monitors/>
- [S4] Postman Insights: <https://learning.postman.com/docs/insights/overview.md>
- [S5] Postman pricing: <https://www.postman.com/pricing/>
- [S6] Treblle pricing: <https://treblle.com/pricing>
- [S7] Apitally home page: <https://apitally.io/>
- [S8] Apitally pricing: <https://apitally.io/pricing>
- [S9] Moesif pricing: <https://www.moesif.com/price>
- [S10] 42Crunch Security Audit: <https://docs.42crunch.com/latest/content/concepts/api_contract_security_audit.htm>
- [S11] StackHawk pricing: <https://www.stackhawk.com/pricing/>
- [S12] Datadog API Inventory: <https://docs.datadoghq.com/security/application_security/api_posture/api_inventory/>
- [S13] Datadog API Findings: <https://docs.datadoghq.com/security/application_security/api_posture/api_findings/>
- [S14] Sentry data scrubbing: <https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/>
- [S15] Sentry uptime monitoring: <https://docs.sentry.io/product/uptime-monitoring/>
- [S16] Apitally Fastify guide: <https://docs.apitally.io/frameworks/fastify>
- [S17] Treblle Fastify guide: <https://docs.treblle.com/integrations/javascript/fastify>
- [S18] OWASP API Security Top 10 2023: <https://owasp.org/API-Security/editions/2023/en/0x11-t10/>
- [S19] Prisma versioning and support: <https://www.prisma.io/docs/versioning-and-support>
- [S20] npm registry metadata for `typescript-eslint`, `typescript` and `prisma`, read with `npm view`
- [S21] PostgreSQL partitioning: <https://www.postgresql.org/docs/current/ddl-partitioning.html>
- [S22] PostgreSQL row security: <https://www.postgresql.org/docs/current/ddl-rowsecurity.html>
- [S23] BullMQ going to production: <https://docs.bullmq.io/guide/going-to-production>
- [S24] BullMQ failing fast when Redis is down: <https://docs.bullmq.io/patterns/failing-fast-when-redis-is-down>
- [S25] OpenAI data controls: <https://platform.openai.com/docs/guides/your-data>
- [S26] OWASP SSRF prevention: <https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html>
- [S27] Cequence API Sentinel announcement: <https://www.cequence.ai/news/api-sentinel-ids-all-published-apis-provides-continuous-api-security-visibility-and-monitoring/>

Also used in other documents:

- [S28] OWASP password storage: <https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html>
- [S29] OWASP multi-tenant security: <https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html>
- [S30] OWASP API8 and API9 detail: <https://owasp.org/API-Security/editions/2023/en/0xa8-security-misconfiguration/>, <https://owasp.org/API-Security/editions/2023/en/0xa9-improper-inventory-management/>
- [S31] Node.js release schedule: <https://nodejs.org/en/about/previous-releases>
- [S32] Fastify long term support: <https://fastify.dev/docs/latest/Reference/LTS/>
- [S33] Next.js self-hosting: <https://nextjs.org/docs/app/guides/self-hosting>
- [S34] GitHub Actions secure use: <https://docs.github.com/en/actions/reference/security/secure-use>
- [S35] Docker Compose startup order: <https://docs.docker.com/compose/how-tos/startup-order/>
- [S36] OpenAI structured outputs: <https://platform.openai.com/docs/guides/structured-outputs>
