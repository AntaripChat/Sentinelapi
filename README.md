# SentinelAPI

**Secure Your APIs. Monitor Everything.**

A multi-tenant platform for API monitoring and security. Developers add a small SDK to their Node.js API, then see traffic, latency and errors, get alerts, and find configuration weaknesses with clear steps to fix them.

> **Status: alpha (M5).** Monitoring and security checks work: accounts and teams, a Fastify plugin, live dashboards, uptime checks, email alerts, and 14 security rules with a score. Threat detection comes next, in M6. Not ready for production.

## Run it

You need Node.js 24 and Docker.

```bash
npm run up
```

Then open <http://localhost:8088>. Emails, such as the sign-up link, arrive in the test inbox at <http://localhost:8035>. For development with hot reload, see [CONTRIBUTING](CONTRIBUTING.md).

### See it with real traffic

Create an account, a project and a **development** API key in the app. Then, with pnpm installed:

```bash
pnpm install
```

```bash
SENTINEL_API_KEY=your-key pnpm demo
```

and in a second terminal:

```bash
pnpm demo:traffic
```

The dashboard shows the first requests within a minute. Add `FAILURE_RATE=0.9` to the first command to trigger an alert. The demo has security weaknesses on purpose; after about a minute the Security page lists them. Start it with `SAFE=1` to see them fixed, and upload `examples/fastify-demo/openapi.yaml` or `openapi-fixed.yaml` for the checks that need a document.

## Monitor your own API

The plugin is described in [packages/sdk-node](packages/sdk-node/README.md). It reports routes, status codes and durations, and never bodies, query strings, cookies or credentials.

## Start here

Short on time? Read these three:

1. [MVP scope and risks](docs/product/03-mvp-scope-and-risks.md)
2. [System architecture](docs/architecture/04-architecture.md)
3. [Decisions](#decisions), below

## Documents

| # | Document | Answers |
| --- | --- | --- |
| 1 | [Product requirements](docs/product/01-product-requirements.md) | What are we building, and for whom? |
| 2 | [Competitor research and OWASP review](docs/product/02-competitor-research.md) | What exists, and where is the gap? |
| 3 | [MVP scope and technical risks](docs/product/03-mvp-scope-and-risks.md) | What comes first, and what could go wrong? |
| 4 | [System architecture](docs/architecture/04-architecture.md) | How does it work, and why this way? |
| 5 | [Architecture diagrams](docs/architecture/05-architecture-diagram.md) | What does it look like? |
| 6 | [ER diagrams](docs/architecture/06-er-diagram.md) | How is the data connected? |
| 7 | [Database design and Prisma schema](docs/architecture/07-database.md) | Tables, indexes, growth, retention, isolation |
| 8 | [Backend modules](docs/architecture/08-backend-modules.md) | Who does what? Rules, score, SDK, jobs |
| 9 | [Frontend pages](docs/architecture/09-frontend-pages.md) | Pages, navigation, charts |
| 10 | [API specification](docs/api/10-api-specification.md) | Endpoints, errors, permissions, limits |
| 11 | [Threat model](docs/security/11-threat-model.md) | How could it be attacked? |
| 12 | [Development roadmap](docs/development/12-development-roadmap.md) | In what order, and when is a step done? |
| 13 | [Testing strategy](docs/development/13-testing-strategy.md) | How do we know it works? |
| 14 | [Deployment strategy](docs/development/14-deployment-strategy.md) | How does it run and recover? |
| 15 | [Load test results](docs/development/15-load-test-results.md) | How much can it take? |

## Decisions

Approved on 17 December 2026.

| # | Question | Decision | Why, or what would change it |
| --- | --- | --- | --- |
| 1 | Is this a portfolio project or a commercial product? | Build it as a serious portfolio project; keep the name for now | A commercial launch needs a trademark check first, as [similar names exist](docs/product/02-competitor-research.md#26-the-name-needs-a-decision) |
| 2 | Pin Prisma 7.10 and TypeScript 6.0, not the newest versions? | Yes | Prisma 8 is a release candidate that may still break; TypeScript 7 is not supported by the lint tools yet |
| 3 | Should customer rate limiting only detect and alert? | Yes | Blocking puts our code in the path of customer traffic |
| 4 | Should client IP tracking be off by default? | Yes, opt-in | On by default improves threat detection from day one, but collects personal data nobody asked for |
| 5 | Is one role per person per organization enough at first? | Yes | Per-project roles add noticeably to M3 |
| 6 | Where will it be deployed? | One server with Docker Compose, plus managed PostgreSQL | Needed by the end of M4. Your budget and preferred provider decide |
| 7 | Is M2 to M6 the right MVP, with AI and reports after it? | Yes | AI can move earlier, but not before M5: it needs findings to explain |

## Stack

Next.js, React, TypeScript, Tailwind, Recharts, TanStack Query · Fastify, Prisma, PostgreSQL, Redis, BullMQ · Docker Compose, Nginx, GitHub Actions. Versions and reasons are in [architecture 4.3](docs/architecture/04-architecture.md#43-stack-and-versions).
