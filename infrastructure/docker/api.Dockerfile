# One backend image for the api, ingest and worker modes, plus a separate image for migrations.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
WORKDIR /repo
RUN npm install --global pnpm@12.6.0

FROM base AS build
COPY .pnpmfile.mjs pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/config/package.json packages/config/
COPY packages/database/package.json packages/database/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter "@sentinelapi/api..."
COPY packages packages
COPY apps/api apps/api
RUN pnpm --filter "@sentinelapi/api..." build
RUN pnpm --filter @sentinelapi/api deploy --prod --legacy /out

# Has the Prisma CLI and is the only container that receives the owner's database URL.
FROM build AS migrate
ENV NODE_ENV=production
WORKDIR /repo/packages/database
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
ENV NODE_ENV=production HOST=0.0.0.0
# npm, Corepack and Yarn are not needed to run the app, and their own dependencies get CVEs.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
COPY --from=build --chown=root:root /out/package.json ./
COPY --from=build --chown=root:root /out/node_modules node_modules
COPY --from=build --chown=root:root /out/dist dist
USER node
HEALTHCHECK --interval=10s --timeout=4s --start-period=15s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server-api.js"]
