# Contributing

## Set up

You need Node.js 24, Docker and pnpm 12 (`npm install --global pnpm@12.6.0`).

| Goal                               | Command                                                           |
| ---------------------------------- | ----------------------------------------------------------------- |
| Run everything in Docker           | `npm run up`, then open <http://localhost:8088>                   |
| Develop with hot reload            | `pnpm install`, then `pnpm dev`, and open <http://localhost:3100> |
| Stop                               | `docker compose --profile app down`                               |
| Stop **and delete all local data** | `docker compose --profile app down --volumes`                     |

The first start creates `.env` with random passwords. They are stored in the database volume, so if you delete `.env`, delete the volumes too.

| Service                              | Address                                  |
| ------------------------------------ | ---------------------------------------- |
| App through Nginx                    | `localhost:8088`                         |
| Web, api, ingest, worker in dev mode | `localhost:3100`, `4100`, `4101`, `4102` |
| PostgreSQL, Redis                    | `localhost:5442`, `localhost:6389`       |
| Test inbox (Mailpit)                 | `localhost:8035`                         |

## Before you finish a change

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration
```

Integration tests start their own PostgreSQL and Redis containers, so Docker must be running.

## Rules that tools enforce

- A route without `config.access` stops the server from starting.
- Modules import each other only through `index.ts`.
- The system database client may be used only in files listed in `eslint.config.js`.
- `$queryRawUnsafe` and `$executeRawUnsafe` are not allowed.
- A table with `organizationId` but no isolation policy fails the tests.

## Changing the database

1. Edit `packages/database/prisma/schema.prisma`.
2. With `pnpm dev` running, create the migration: `pnpm db:migrate`.
3. Read the SQL. For a new tenant table, add row-level security in the same migration, as in `20261217000100_platform_sql`.
4. Never edit a migration that has been released.

## Adding a dependency

Say why in the pull request. New packages may not run install scripts unless listed under `allowBuilds` in `pnpm-workspace.yaml`, and pnpm refuses very recent releases. Do not work around that.
