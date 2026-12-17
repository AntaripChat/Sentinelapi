# 9. Frontend pages

## 9.1 Approach

Next.js App Router with a public area and a client-rendered dashboard behind login. Public pages are rendered per request, because the Content Security Policy needs a new nonce each time. The organization, project and environment are in the URL, so every view can be shared and bookmarked:

```text
/o/[orgSlug]/p/[projectSlug]/monitoring?env=production&range=24h
```

The slug is turned into an ID using the list from `GET /organizations`. That ID is sent as `X-Organization-Id`, and the server checks it every time. Hiding a button in the UI is a convenience, never a security control.

| Kind of state | Where it lives |
| --- | --- |
| Server data | TanStack Query |
| Filters, tabs, sorting | URL |
| Forms | React Hook Form with the shared Zod schemas |
| Access token | Memory only |
| Theme | `localStorage`, following the system by default |

## 9.2 Pages

| # | Page | Route | Shows | Main API calls | Milestone |
| --- | --- | --- | --- | --- | --- |
| 1 | Landing | `/` | What it does, what is collected, how to install | none | M2 |
| 2 | Register | `/register`, `/verify-email` | Sign-up and verification | `POST /auth/register`, `POST /auth/verify-email` | M3 |
| 3 | Login | `/login`, `/forgot-password`, `/reset-password` | Login and recovery | `POST /auth/login`, `POST /auth/forgot-password`, `POST /auth/reset-password` | M3 |
| 4 | Accept invitation | `/invite` | Join an organization | `POST /invitations/accept` | M3 |
| 5 | Organization dashboard | `/o/[org]` | All projects with status, score, open alerts | `GET /projects`, `GET /alerts` | M3 list, M4 data |
| 6 | Project dashboard | `/o/[org]/p/[project]` | Requests, uptime, latency, error rate, score, findings, alerts, environment comparison | `GET /projects/:id/health`, `GET /projects/:id/metrics`, `GET /projects/:id/security-score` | M4 |
| 7 | Monitoring | `.../monitoring` | Volume, response time, error rate and status charts | `GET /projects/:id/metrics`, `GET /environments/:id/uptime` | M4 |
| 8 | Endpoint analytics | `.../endpoints`, `.../endpoints/[id]` | Sortable table, detail, recent events, "sensitive" switch | `GET /projects/:id/endpoints`, `GET /endpoints/:id`, `GET /projects/:id/events` | M4 |
| 9 | Alerts | `.../alerts` | Open and past alerts, rules, channels | `GET /alerts`, `PATCH /alerts/:id`, `GET /alert-rules`, `GET /notification-channels` | M4 |
| 10 | Project settings | `.../settings` | Name, environments, target verification, retention | `PATCH /projects/:id`, `PATCH /environments/:id`, `PUT /environments/:id/target` | M3, M4 |
| 11 | API keys | `.../api-keys` | Create, copy once, revoke, last used | `POST /environments/:id/api-keys`, `DELETE /api-keys/:id` | M3 |
| 12 | Security findings | `.../security`, `.../security/[id]` | Score, coverage, findings, evidence, fix, OpenAPI upload | `GET /projects/:id/findings`, `GET /security/findings/:id`, `POST /projects/:id/security-scans` | M5 |
| 13 | Threat detection | `.../threats` | Threat and abuse alerts, reasons, top clients | `GET /projects/:id/threats/summary`, `GET /alerts` | M6 |
| 14 | AI assistant | `.../assistant` | Questions, history, "what was sent" | `POST /ai/ask`, `POST /ai/analyze-project`, `GET /ai/analyses` | M7 |
| 15 | Reports | `.../reports` | Create, list, download | `POST /projects/:id/reports`, `GET /reports/:id/download` | M8 |
| 16 | Team | `/o/[org]/team` | Members, roles, invitations | `GET /organizations/:id/members`, `POST /organizations/:id/invitations` | M3 |
| 17 | Organization settings | `/o/[org]/settings` | Name, AI opt-in, usage, audit log, deletion | `PATCH /organizations/:id`, `GET /organizations/:id/audit-logs`, `GET /organizations/:id/usage` | M3, M7, M8 |
| 18 | Profile | `/profile` | Name, password, sessions | `PATCH /me`, `GET /me/sessions` | M3 |
| 19 | Notifications | `/o/[org]/notifications` | In-app messages and personal settings for this organization | `GET /notifications`, `PUT /me/notification-preferences` | M4 |

## 9.3 Navigation

```text
[Organization ▾]  [Project ▾]  [Environment ▾]  [Last 24 hours ▾]        [Bell] [Theme] [User]
┌─────────────────┐
│ Overview        │
│ Monitoring      │
│ Endpoints       │
│ Security        │
│ Threats         │
│ Alerts          │
│ Assistant       │
│ Reports         │
│ ─────────────── │
│ API keys        │
│ Settings        │
└─────────────────┘
```

Below 768 px the sidebar becomes a drawer and tables become stacked cards. Menu items appear only once their milestone has shipped, so there are no dead links.

## 9.4 Charts

| Data | Chart | Note |
| --- | --- | --- |
| Response time | Lines: average, P95, P99 | Same scale |
| Error rate | Line with the limit of the active alert rule | Percent |
| Requests over time | Stacked bars | 2xx, 3xx, 4xx, failed. Shows volume and status in one chart |
| Top endpoints | Sortable table | By requests, error rate, average, P95 or P99 |
| Findings by severity | Horizontal bars | Severity also as text and icon |

A gap in the data is drawn as a gap, never as zero. An environment that stopped reporting is shown as "Not reporting". Every chart has a table view.

## 9.5 Shared components

`AppShell`, `FilterBar`, `DataTable`, `StatTile`, `ChartCard`, `StatusBadge`, `SeverityBadge`, `EvidencePanel`, `AiPanel`, `EmptyState`, `ErrorState`, `ConfirmDialog`, `CopyOnce`, `FormField`.

Every page handles five states: loading, empty (with the next step to take), error (with the request ID), no permission, and data.

## 9.6 Accessibility and honesty

- Full keyboard use, visible focus, labelled fields, errors linked to their input and announced.
- Colour is never the only signal.
- If demo data is ever shown, the page has a permanent "Demo data" banner. Real projects never show sample numbers.
- AI text sits in its own panel, marked "AI-generated. Check before acting."
