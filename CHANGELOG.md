# Changelog

## Unreleased

### M5: Security engine

- 14 deterministic rules for headers, CORS, rate limiting, HTTPS, debug endpoints, error details, authentication, validation, cookies, documentation and inventory
- Evidence from the plugin's configuration report, the OpenAPI document, real traffic, and up to five harmless requests to a verified host
- Findings with evidence, impact and remediation; accept, mark as false positive, reopen; fixed automatically by the next scan
- Security score with coverage and the reasons why checks did not run
- Alert while a critical finding is open
- Fix: data migrations now reach existing rows, which forced row-level security had hidden

### M4: Monitoring

- `@sentinelapi/node`: Fastify plugin that reports route, status and duration, and stays out of the way when something fails
- Ingestion with per-key limits, compression, duplicate detection and backpressure
- Metrics per minute, hour and day, with percentiles from histograms; retention and erasure of deleted data
- Project dashboard, monitoring charts, endpoint analytics
- Uptime checks for hosts whose control is proven, behind a guard against SSRF
- Alert rules for downtime, errors, slow responses and dropped traffic; in-app and email notifications
- Demo API and load test

### M3: Authentication and multi-tenancy

- Accounts: sign-up with email confirmation, login, logout, password reset and change, device list, deletion
- Argon2id passwords, 10-minute access tokens, rotating refresh tokens with reuse detection
- Login limits and growing delays, shared by all server processes
- Organizations with four roles, invitations, ownership transfer and an audit log
- Projects with three environments, and API keys that are shown once and stored hashed
- Two independent layers of tenant isolation, each tested with the other switched off
- Pages for all of the above

### M2: Foundation

- pnpm monorepo with strict TypeScript, type-aware linting and module boundary rules
- PostgreSQL schema with daily event partitions, row-level security and three database roles
- Fastify backend in three modes: api, ingest, worker
- Standard error format, request IDs, log redaction, secure headers, health checks, OpenAPI
- Scheduled creation of event partitions
- Next.js landing page with light and dark themes and a nonce-based Content Security Policy
- Docker Compose stack behind Nginx, started with one command
- GitHub Actions workflow

### M1: Planning

- Requirements, research, architecture, API, threat model and roadmap
