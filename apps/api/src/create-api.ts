import cookie from '@fastify/cookie';
import { createClient, ping } from '@sentinelapi/database';
import { createSystemDatabase } from '@sentinelapi/database/system';
import {
  authRoutes,
  createAccessTokens,
  createAuthService,
  createSessions,
} from './modules/auth/index.js';
import {
  alertRoutes,
  createAlertsService,
  createDefaultRules,
  openHealthAlerts,
} from './modules/alerts/index.js';
import { createEmailQueue, type EmailSender } from './modules/email/index.js';
import { createMonitoringService, monitoringRoutes } from './modules/monitoring/index.js';
import { createNotificationsService, notificationRoutes } from './modules/notifications/index.js';
import { createOrganizationsService, organizationRoutes } from './modules/organizations/index.js';
import {
  activePrefixes,
  createApiKeyCache,
  createProjectsService,
  projectRoutes,
} from './modules/projects/index.js';
import {
  createScanQueue,
  createSecurityService,
  securityRoutes,
} from './modules/security/index.js';
import { createUptimeService, uptimeRoutes, uptimeSince } from './modules/uptime/index.js';
import { buildApp } from './platform/build-app.js';
import type { ApiConfig } from './platform/config.js';
import { createRateLimiter } from './platform/rate-limit.js';
import { connectRedis, createRequestRedis } from './platform/redis.js';
import { createSafeHttpClient, type SafeHttpClient } from './platform/safe-http.js';

const USER_LIMIT = { scope: 'dashboard:user', max: 300, windowSeconds: 60 };

/** What tests replace: the clock, the mailbox and the outside world. */
export interface ApiOverrides {
  now?: () => Date;
  email?: EmailSender;
  http?: SafeHttpClient;
}

/** Connects the modules of the dashboard API. This is the only place that knows all of them. */
export async function createApi(config: ApiConfig, overrides: ApiOverrides = {}) {
  const now = overrides.now ?? (() => new Date());
  const db = createClient({
    url: config.DATABASE_URL_APP,
    maxConnections: config.DATABASE_POOL_SIZE,
  });
  const systemDb = createSystemDatabase({ url: config.DATABASE_URL_SYSTEM, maxConnections: 5 });
  const queueRedis = createRequestRedis(config.REDIS_QUEUE_URL);
  const cacheRedis = createRequestRedis(config.REDIS_CACHE_URL);

  const limiter = createRateLimiter(cacheRedis);
  const accessTokens = createAccessTokens(config.JWT_SECRET);
  const sessions = createSessions(db, accessTokens, now);

  const app = await buildApp({
    config,
    mode: 'api',
    checks: {
      postgres: () => ping(db),
      redisQueue: () => queueRedis.ping(),
      redisCache: () => cacheRedis.ping(),
    },
    access: {
      users: {
        authenticate: (token) => sessions.authenticate(token),
        findMembership: (organizationId, userId) => systemDb.findMembership(organizationId, userId),
        // The dashboard keeps working without Redis; signing in does not.
        countRequest: (userId) => limiter.consume(USER_LIMIT, userId, { failOpen: true }),
      },
    },
  });
  connectRedis(queueRedis, app.log);
  connectRedis(cacheRedis, app.log);

  const emailQueue = createEmailQueue(queueRedis, app.log);
  const email = overrides.email ?? emailQueue;
  const appUrl = config.APP_URL;

  const keyCache = createApiKeyCache(cacheRedis);
  const http =
    overrides.http ?? createSafeHttpClient({ allowPrivateTargets: config.ALLOW_PRIVATE_TARGETS });

  const auth = createAuthService({
    db,
    leaveAllOrganizations: (userId) => systemDb.leaveAllOrganizations(userId),
    email,
    limiter,
    sessions,
    appUrl,
    now,
  });
  const organizations = createOrganizationsService({
    db,
    findPendingInvitation: (hash, at) => systemDb.findPendingInvitation(hash, at),
    confirmPassword: (userId, password) => auth.confirmPassword(userId, password),
    forgetKeys: async (tx) => {
      const prefixes = await activePrefixes(tx, {});
      return () => keyCache.forget(prefixes);
    },
    email,
    appUrl,
    now,
  });
  const projects = createProjectsService({
    db,
    now,
    keyCache,
    onCreated: createDefaultRules,
  });
  const monitoring = createMonitoringService({
    db,
    now,
    signals: { openAlerts: openHealthAlerts, uptimeSince },
  });
  const uptime = createUptimeService({ db, http, limiter, now });
  const alerts = createAlertsService({ db, now });
  const notifications = createNotificationsService({ db, email, limiter, now });
  const scanQueue = createScanQueue(queueRedis, app.log);
  const security = createSecurityService({ db, scans: scanQueue, limiter, now });

  await app.register(cookie);
  const prefix = '/api/v1';
  await app.register(authRoutes, { prefix, service: auth, sessions, accessTokens, appUrl });
  await app.register(organizationRoutes, {
    prefix,
    service: organizations,
    listOrganizations: (userId) => systemDb.listOrganizations(userId),
  });
  await app.register(projectRoutes, { prefix, service: projects });
  await app.register(monitoringRoutes, { prefix, service: monitoring });
  await app.register(uptimeRoutes, { prefix, service: uptime });
  await app.register(alertRoutes, { prefix, service: alerts });
  await app.register(notificationRoutes, { prefix, service: notifications });
  await app.register(securityRoutes, { prefix, service: security });

  app.addHook('onClose', async () => {
    await emailQueue.close();
    await scanQueue.close();
    queueRedis.disconnect();
    cacheRedis.disconnect();
    await db.$disconnect();
    await systemDb.close();
  });
  return app;
}
