# 5. Architecture diagrams

## 5.1 System overview

```mermaid
flowchart TB
  subgraph customer["Customer side"]
    browser["Browser"]
    capi["Customer API + @sentinelapi/node"]
    hook["Customer webhook receiver"]
  end

  nginx["Nginx: TLS, size limits, routing"]

  subgraph app["SentinelAPI: web app, plus one backend image in three modes"]
    web["web: Next.js"]
    api["api mode: dashboard requests"]
    ingest["ingest mode: telemetry only"]
    worker["worker mode: background jobs"]
    safe["SafeHttpClient: SSRF guard"]
  end

  subgraph data["Data"]
    pg[("PostgreSQL")]
    rq[("Redis: queues")]
    rc[("Redis: cache and counters")]
  end

  subgraph ext["External services"]
    mail["Email provider"]
    ai["OpenAI API, opt-in"]
  end

  browser --> nginx
  capi -->|"batched events, API key"| nginx
  nginx -->|"/"| web
  nginx -->|"/api/v1"| api
  nginx -->|"/api/v1/ingestion"| ingest

  api --> pg
  api --> rc
  api -->|"add jobs"| rq
  ingest -->|"key lookup"| rc
  ingest -->|"cache miss"| pg
  ingest -->|"add batch"| rq
  rq --> worker
  worker --> pg
  worker --> safe
  worker --> mail
  worker --> ai
  safe -->|"uptime and safe checks, verified hosts only"| capi
  safe -->|"signed webhook"| hook
```

Both Redis boxes are one server in development and small deployments. They have separate connection settings so they can be split without code changes.

## 5.2 Ingestion sequence

```mermaid
sequenceDiagram
  participant S as SDK
  participant I as ingest
  participant R as Redis
  participant W as worker
  participant P as PostgreSQL

  S->>S: Record event after response is sent
  S->>I: POST /ingestion/events (batchId, up to 500 events)
  I->>R: Look up API key and rate limit
  I->>I: Validate payload
  alt Queue is full or Redis is down
    I-->>S: 503 with Retry-After
    S->>S: Back off, keep bounded buffer
  else Accepted
    I->>R: Add job
    I-->>S: 202 Accepted
    R->>W: Deliver job
    W->>P: BEGIN and set tenant
    W->>P: Insert batchId
    alt batchId already exists
      W->>P: ROLLBACK, nothing counted twice
    else New batch
      W->>P: Insert events, add to minute metrics
      W->>P: COMMIT
    end
  end
```

## 5.3 Detection and alerting

```mermaid
flowchart LR
  metrics["Minute metrics"] --> detect["detect job, every minute"]
  raw["Raw events, last 5 to 15 min"] --> detect
  uptime["Uptime checks"] --> detect
  scan["Security scan"] -->|"new critical finding"| alert
  detect --> cond{"Over threshold and enough samples?"}
  cond -->|"no"| recover["Count toward recovery"]
  cond -->|"yes"| live{"Live alert for this rule and group?"}
  live -->|"yes"| update["Update last seen and evidence"]
  live -->|"no"| alert["Create alert with reason"]
  alert --> outbox["Notification rows: PENDING"]
  outbox --> notify["notify job"]
  notify --> inapp["In-app"]
  notify --> email["Email"]
  notify --> webhook["Webhook"]
```

## 5.4 Tenant check on every request

```mermaid
flowchart LR
  req["Request + X-Organization-Id"] --> auth{"Valid access token and live session?"}
  auth -->|"no"| e401["401"]
  auth -->|"yes"| member{"Member of that organization?"}
  member -->|"no"| e404["404"]
  member -->|"yes"| perm{"Role has the permission?"}
  perm -->|"no"| e403["403"]
  perm -->|"yes"| tx["Transaction: set app.org_id"]
  tx --> rls["PostgreSQL row-level security filters rows"]
  rls --> found{"Row visible?"}
  found -->|"no"| e404b["404"]
  found -->|"yes"| ok["Response"]
```
