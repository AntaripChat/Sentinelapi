# 14. Deployment strategy

## 14.1 Environments

| | Local | Staging | Production |
| --- | --- | --- | --- |
| Runs on | Docker Compose, apps with hot reload | One server with Compose | One server with Compose at first |
| Database | Container | Container or managed | **Managed PostgreSQL recommended** |
| Email | Mailpit | Provider, test addresses only | Provider |
| AI | Fake provider | Real, low limit | Real, if opted in |
| Data | Seed script, labelled as demo | Synthetic | Real; never copied elsewhere |

## 14.2 Recommended production setup

One Linux server running Compose, with a managed PostgreSQL service.

**Why not Kubernetes?** It solves problems this project does not have yet, and takes time to run safely. The containers are stateless, so moving later is a deployment change, not a rewrite.

**Why a managed database?** Backups and point-in-time recovery are the part that hurts most when done wrong. The service must let you create a role with `BYPASSRLS`, or offer a way around it. **Check this before choosing a provider.** If it cannot, the system role gets its own explicit policies instead.

**What you give up:** one server is a single point of failure. Deployments cause a short interruption, during which the SDK buffers events.

## 14.3 Containers

| Service | Image | Notes |
| --- | --- | --- |
| `nginx` | nginx | The only public ports: 80 and 443 |
| `web` | `apps/web` | Next.js standalone output |
| `api`, `ingest`, `worker` | `apps/api`, one image | Different start command |
| `migrate` | Own image from the same Dockerfile | Runs once before the others start. Only this image has the Prisma CLI and the owner password |
| `postgres` | `postgres:17-alpine` | Local and staging |
| `redis` | `redis:7-alpine` | `noeviction`, append-only file on |

Images are built in stages, pinned by digest, run as a non-root user and hold no secrets. Services start only when their dependencies report healthy, and `migrate` must finish successfully first.

## 14.4 Nginx

TLS and redirect to HTTPS, HSTS, size limits (64 KB in general, larger for ingestion and OpenAPI upload), connection limits, and routing of `/`, `/api/v1` and `/api/v1/ingestion`. Forwarded IP headers are overwritten, not appended, so callers cannot fake their address and avoid rate limits. Health routes are not public. Upstream names are resolved again every few seconds; otherwise Nginx keeps sending traffic to the address of a container that was replaced.

## 14.5 CI and CD with GitHub Actions

```mermaid
flowchart LR
  pr["Pull request"] --> checks["Lint, types, unit"]
  checks --> integ["Integration and isolation suite"]
  integ --> build["Build images"]
  build --> e2e["End-to-end tests"]
  e2e --> scan["Dependency, image and secret scan"]
  scan --> merge["Merge to main"]
  merge --> stg["Deploy to staging, smoke test"]
  stg --> approve{"Manual approval"}
  approve --> prod["Deploy to production"]
  prod --> smoke{"Smoke test passes?"}
  smoke -->|"no"| back["Return to previous image"]
```

Third-party actions are pinned to a full commit hash, and the workflow token is read-only unless a job needs more. The SDK is published from CI by a separate, manually approved workflow.

## 14.6 Migrations

- `prisma migrate deploy` runs as `sentinel_owner`, in its own container. The application never has this right.
- Changes are made in two releases: first **add** the new structure while old code still works, and **remove** the old one later. This is what makes returning to the previous image safe.
- Large indexes are created with `CONCURRENTLY`, in their own migration.
- A mistake is corrected with a new migration, not by editing an old one.

## 14.7 Configuration

| Group | Variables |
| --- | --- |
| General | `APP_ENV`, `APP_URL`, `LOG_LEVEL`, `HOST`, `PORT`, `TRUSTED_PROXY_HOPS` |
| Database | `DATABASE_URL_APP`, `DATABASE_URL_SYSTEM`, `DATABASE_POOL_SIZE`, `DATABASE_URL_OWNER` (migration container only) |
| Redis | `REDIS_QUEUE_URL`, `REDIS_CACHE_URL` |
| Secrets | `JWT_SECRET` (api only), `ENCRYPTION_KEY` (from M6) |
| Email | `SMTP_URL`, `EMAIL_FROM` (worker only) |
| AI | `AI_PROVIDER`, `AI_MODEL`, `OPENAI_API_KEY` |
| Limits | `RAW_RETENTION_DAYS`, `INGEST_MAX_QUEUE_DEPTH`, `ALLOW_PRIVATE_TARGETS` (refused in production) |

## 14.8 Backups and recovery

| Item | Plan |
| --- | --- |
| PostgreSQL | Daily backup and point-in-time recovery, kept 14 days, encrypted, in a different location |
| Redis | Append-only file. Not backed up: queues are temporary |
| Secrets | Stored separately from backups. Without `ENCRYPTION_KEY`, webhook secrets cannot be recovered |
| Target data loss | At most 15 minutes |
| Target recovery time | At most 4 hours |
| Proof | A restore exercise in M8, then every three months |

After a restore, deletions made since the backup must be repeated, so erased customers do not come back.

## 14.9 Monitoring SentinelAPI itself

- JSON logs with request IDs, kept for 14 days.
- Operator alerts: health check failing, oldest job over 2 minutes, failed jobs, 5xx rate, disk above 80%, missing partition for tomorrow, failed backup.
- These alerts must **not** depend on SentinelAPI. An external uptime service watches it, because a tool that is down cannot report that it is down.
- Our own API also runs `@sentinelapi/node`, sending to the staging server. It is a good everyday test, and avoids a loop where reporting creates more reporting.

## 14.10 Deployment checklist

Secrets set and different in each environment · three database roles created · TLS valid · backup restored once · `ALLOW_PRIVATE_TARGETS` off · outbound firewall active · Super Admin created from the server command · external uptime check active.
