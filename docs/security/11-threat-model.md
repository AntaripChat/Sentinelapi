# 11. Security threat model

A security product that leaks its customers' weaknesses is worse than no product. A list of open findings is a map for an attacker, so it is treated as our most sensitive data.

## 11.1 What we protect

| Asset | Why it matters |
| --- | --- |
| Findings and posture data | Shows exactly where customers are weak |
| Tenant telemetry | Reveals traffic, routes and masked client data |
| Password hashes, sessions, API keys | Account takeover |
| Webhook signing secrets, JWT key, encryption key | Forged messages and tokens |
| Our outbound network position | Could be turned against other systems |
| Our SDK package | Runs inside every customer's API |

## 11.2 Trust boundaries

```mermaid
flowchart LR
  subgraph untrusted["Untrusted"]
    user["Browser"]
    sdk["SDK traffic: anyone holding a key"]
    spec["Uploaded OpenAPI files"]
    remote["Customer URLs"]
  end
  subgraph trusted["SentinelAPI private network"]
    edge["Nginx"]
    svc["api and ingest"]
    wrk["worker"]
    store[("PostgreSQL and Redis")]
  end
  subgraph third["Third parties"]
    llm["AI provider"]
    smtp["Email provider"]
  end
  user -->|"1"| edge
  sdk -->|"2"| edge
  spec -->|"3"| svc
  edge --> svc
  svc --> store
  store --> wrk
  wrk -->|"4"| remote
  wrk -->|"5"| llm
  wrk --> smtp
```

Boundaries 2 and 3 carry data that looks technical but is fully controlled by someone else. Boundary 4 is where SSRF happens. Boundary 5 is where data can leak out.

## 11.3 Threats

STRIDE letters: **S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, **E**levation of privilege.

| ID | Threat | Type | Main controls | Built in |
| --- | --- | --- | --- | --- |
| T-01 | Changing an ID to read another tenant's data | I, E | Scoped repositories, forced row-level security, composite keys, 404 responses | M3 |
| T-02 | A forged or swapped `X-Organization-Id` | E | Membership checked on every request | M3 |
| T-03 | Password guessing and credential stuffing | S | Argon2id, limits by IP and account, weak-password check | M3 |
| T-04 | Stolen refresh token | S | `HttpOnly` cookie, rotation, reuse detection, session list | M3 |
| T-05 | Raising your own role, or inviting someone above yourself | E | Role ceiling, no self-change, one-owner index, audit | M3 |
| T-06 | Sending extra fields such as `role` or `organizationId` | E | Unknown fields rejected; server sets ownership fields | M3 |
| T-07 | Finding out which emails have accounts | I | Identical answers and comparable timing | M3 |
| T-08 | Cross-site scripting (XSS) | T, I | React escaping, strict Content Security Policy, no raw HTML, token not in storage | M2, M3 |
| T-09 | Cross-site request forgery (CSRF) | T | Bearer tokens; the cookie is limited to `/auth`, `SameSite=Strict`, with an `Origin` check | M3 |
| T-10 | SQL injection | T, I | Prisma parameters; `$queryRawUnsafe` banned by lint | M2 |
| T-11 | Leaked ingestion API key | S, T | Write-only, one environment, revocable, stored hashed | M3 |
| T-12 | Fake telemetry from someone holding a key | T | Cannot be fully prevented; limits, key rotation, `lastUsedAt` | M4 |
| T-13 | Floods, huge bodies, decompression bombs | D | Nginx limits, unpacked size limit, backpressure, quotas | M4 |
| T-14 | Endless fake route names | D | 1,000 endpoints per environment, then `__other__` | M4 |
| T-15 | SSRF through webhooks, uptime or safe checks | I, E | Section 11.4 | M4 |
| T-16 | Scanning a host the customer does not own | E | Ownership proof, recorded authorization, harmless requests only | M4, M5 |
| T-17 | The SDK captures secrets | I | Never reads those fields; planted-secret tests | M4 |
| T-18 | Harmful OpenAPI file: huge, deeply nested, remote references | D, I | Size and depth limits, time limit, no remote fetching, safe YAML parser | M5 |
| T-19 | Secrets in OpenAPI examples | I | `example` and `default` values removed before saving | M5 |
| T-20 | Prompt injection through route names or questions | T, I | Data kept apart from instructions, no tools, fixed schema, own tenant's data only | M7 |
| T-21 | Sensitive data sent to the AI provider | I | Opt-in, allow-list, secret check, visible record | M7 |
| T-22 | Formula injection in CSV | T | Dangerous first characters escaped | M8 |
| T-23 | Compromised dependency or build action | T, E | Lockfile, dependency audit, actions pinned to a commit, minimal permissions | M2 |
| T-24 | Compromised SDK release | T | One dependency, publishing from CI with provenance, two-factor on npm | M4 |
| T-25 | Secrets in logs or error messages | I | Log redaction, generic errors, tests on log output | M2 |
| T-26 | An administrator denies an action | R | Append-only audit log; the app role cannot edit it | M3 |
| T-27 | A platform employee reads tenant data | I | Super Admin has no tenant access; database access is restricted and logged | M8 |
| T-29 | Registering with someone else's email and waiting for them to confirm it | S | Confirming needs the password too; a second registration never replaces the first password | M3 |
| T-30 | One-time links in the email queue | I | Jobs are deleted when finished; links expire and work once; Redis is on the private network | M3 |
| T-28 | Data crosses tenants through cache or queues | I | Cache keys include the organization; jobs reopen their own tenant context | M3 |

## 11.4 SSRF controls

Webhooks, uptime and safe checks all call addresses typed in by users. `SafeHttpClient` applies these in order:

1. Only `http` and `https` on their normal ports. Webhooks (M6) will accept `https` only.
2. No user name or password in the URL. IP addresses in unusual notation are turned into the normal form before they are checked.
3. Resolve the name, then check **every** returned address. Private, loopback, link-local (which includes the cloud metadata address `169.254.169.254`), multicast, reserved and IPv4-in-IPv6 ranges are refused.
4. **Connect to the address that was checked**, keeping the original host name for TLS. Without this, an attacker's DNS can give a safe address for the check and an internal one for the connection (DNS rebinding).
5. Redirects are not followed.
6. Time limit 10 seconds, at most 64 KB read. Response bodies are never shown to the user, only the status and timing.
7. Outside the code: production firewall rules stop workers from reaching private ranges, apart from PostgreSQL and Redis.

Development needs to reach `localhost`. A setting allows this, and the server **refuses to start** if it is on in production.

## 11.5 Secrets

| Secret | Stored as |
| --- | --- |
| Passwords | Argon2id |
| API keys, refresh tokens, one-time tokens | SHA-256 |
| Webhook signing secrets | AES-256-GCM, with the key outside the database |
| JWT key, encryption key, database passwords, provider keys | Environment or secret manager, never in Git |

`.env` files are ignored by Git and only `.env.example` with placeholder values is committed. A secret scanner runs in CI. All settings are validated at start-up, so a missing or weak value stops the server with a clear message.

## 11.6 Audit events

Login success and failure, password change and reset, session revocation, token reuse detected, member and role changes, ownership transfer, API key creation and revocation, target verification and authorization, finding status changes, alert rule and channel changes, AI opt-in, report download, deletion of projects and organizations.

## 11.7 Privacy

- Client IPs are collected only if the customer turns it on, then hashed and shortened (`/24` for IPv4, `/48` for IPv6).
- The customer decides what goes into consumer IDs, and the documentation tells them not to use emails.
- A masked IP can still be personal data under some laws. A real launch needs legal advice, a privacy policy and a data processing agreement. This plan does not replace those.

## 11.8 Risks we accept for now

| Risk | Why it is accepted |
| --- | --- |
| No two-factor login in the MVP | Strongly recommended before real customers; planned right after v1.0 |
| A stolen access token works for up to 10 minutes | Limited further by the session check on each request |
| A customer can send false data about their own API | It affects only their own dashboard |
| One region, one uptime location | Cost; stated in the product |

The security design itself needs an independent review before real customers rely on it.
