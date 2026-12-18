import { randomUUID } from 'node:crypto';
import { createClient, type PrismaClient } from '@sentinelapi/database';
import type { FindingDetail, PostureReport, Project, SecurityScore } from '@sentinelapi/shared';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createIngest } from '../src/create-ingest.js';
import { evaluateEnvironment } from '../src/modules/detection/index.js';
import {
  INGEST_QUEUE,
  storeBatch,
  type IngestJob,
  type PostureJob,
} from '../src/modules/ingestion/index.js';
import { createScanQueue, storePosture } from '../src/modules/security/index.js';
import { runScan, type ScanJob } from '../src/modules/security/scan.js';
import { loadIngestConfig } from '../src/platform/config.js';
import { createWorker } from '../src/platform/jobs.js';
import { connectRedis, createWorkerRedis } from '../src/platform/redis.js';
import type { SafeHttpClient, SafeResponse } from '../src/platform/safe-http.js';
import { startApi, type Account, type Api } from './harness.js';

let api: Api;
let ingest: Awaited<ReturnType<typeof createIngest>>;
let appDb: PrismaClient;
let raw: PrismaClient;
let workers: Worker[];
let owner: Account;
let org: string;
let project: Project;
let key: string;
/** What the host answers to the safe checks, by URL. */
let site: Map<string, Partial<SafeResponse>>;
const requested: string[] = [];

const http: SafeHttpClient = {
  assertAllowed: () => Promise.resolve(),
  get: (url) => {
    requested.push(url);
    const page = site.get(url) ?? { status: 404 };
    return Promise.resolve({ status: 200, latencyMs: 1, headers: {}, body: '', ...page });
  },
};

beforeAll(async () => {
  const services = inject('services');
  api = await startApi();
  appDb = createClient({ url: services.databaseApp, maxConnections: 5 });
  raw = createClient({ url: services.databaseSystem, maxConnections: 2 });
  ingest = await createIngest(
    loadIngestConfig({
      APP_ENV: 'test',
      APP_URL: 'http://localhost',
      PORT: '0',
      LOG_LEVEL: 'silent',
      DATABASE_URL_APP: services.databaseApp,
      DATABASE_URL_SYSTEM: services.databaseSystem,
      REDIS_QUEUE_URL: services.redis,
      REDIS_CACHE_URL: services.redis,
    }),
  );
  const redis = createWorkerRedis(services.redis);
  connectRedis(redis, ingest.log);
  const scans = createScanQueue(redis, ingest.log);
  const log = ingest.log;
  workers = [
    createWorker<IngestJob | PostureJob>(
      INGEST_QUEUE,
      async (job) => {
        if (job.name === 'posture') await storePosture(appDb, scans, job.data as PostureJob);
        else await storeBatch(appDb, job.data as IngestJob);
      },
      { redis, log },
    ),
    createWorker<ScanJob>('scan', (job) => runScan(appDb, http, job.data, () => new Date()), {
      redis,
      log,
    }),
  ];
  await vi.waitFor(async () => expect((await ingest.inject('/health/ready')).statusCode).toBe(200));
});
afterAll(async () => {
  await Promise.all(workers.map((worker) => worker.close()));
  await ingest.close();
  await api.app.close();
  await Promise.all([appDb.$disconnect(), raw.$disconnect()]);
});

beforeEach(async () => {
  owner = await api.createAccount();
  org = (await api.createOrganization(owner)).id;
  project = await api.createProject(org, owner);
  ({ key } = await api.must<{ key: string }>(201, 'POST', `/environments/${env()}/api-keys`, {
    token: owner.token,
    org,
    body: { name: 'sdk' },
  }));
  site = new Map();
});

const env = (type = 'PRODUCTION') => project.environments.find((e) => e.type === type)?.id ?? '';
const as = () => ({ token: owner.token, org });

/** An app with every weakness the SDK can see. */
const weak = (): PostureReport => ({
  routes: [
    {
      method: 'GET',
      url: '/debug/config',
      hasBodySchema: false,
      hasQuerySchema: false,
      anonymousSuccess: true,
    },
    {
      method: 'POST',
      url: '/orders',
      hasBodySchema: false,
      hasQuerySchema: false,
      anonymousSuccess: false,
    },
    {
      method: 'GET',
      url: '/products',
      hasBodySchema: false,
      hasQuerySchema: false,
      anonymousSuccess: true,
    },
  ],
  plugins: [],
  responses: {
    sampled: 50,
    httpsRequests: 50,
    httpRequests: 0,
    headerCounts: { 'x-powered-by': 50 },
    hstsMaxAgeMin: null,
    serverHeaderHasVersion: false,
    cors: { wildcard: false, credentials: true, echoedOrigins: 5 },
    cookies: { total: 3, withoutSecure: 3, withoutHttpOnly: 3, withoutSameSite: 3 },
    status429: 0,
  },
});

/** The same app after following every recommendation. */
const fixed = (): PostureReport => ({
  routes: [
    {
      method: 'POST',
      url: '/orders',
      hasBodySchema: true,
      hasQuerySchema: false,
      anonymousSuccess: false,
    },
    {
      method: 'GET',
      url: '/products',
      hasBodySchema: false,
      hasQuerySchema: true,
      anonymousSuccess: true,
    },
  ],
  plugins: ['@fastify/helmet', '@fastify/rate-limit', '@fastify/cors'],
  responses: {
    sampled: 50,
    httpsRequests: 50,
    httpRequests: 0,
    headerCounts: {
      'strict-transport-security': 50,
      'x-content-type-options': 50,
      'x-ratelimit-limit': 50,
    },
    hstsMaxAgeMin: 31_536_000,
    serverHeaderHasVersion: false,
    cors: { wildcard: false, credentials: true, echoedOrigins: 1 },
    cookies: { total: 3, withoutSecure: 0, withoutHttpOnly: 0, withoutSameSite: 0 },
    status429: 0,
  },
});

async function report(posture: PostureReport) {
  const response = await ingest.inject({
    method: 'POST',
    url: '/api/v1/ingestion/posture',
    headers: { authorization: `Bearer ${key}` },
    payload: { environment: 'production', sdk: { name: 'test', version: '0' }, posture },
  });
  expect(response.statusCode, response.body).toBe(202);
}

const findings = async (query = '') =>
  (
    await api.must<{ data: (FindingDetail & { endpoint: { route: string } | null })[] }>(
      200,
      'GET',
      `/projects/${project.id}/findings?environmentId=${env()}${query}`,
      as(),
    )
  ).data;
const score = () =>
  api.must<SecurityScore>(
    200,
    'GET',
    `/projects/${project.id}/security-score?environmentId=${env()}`,
    as(),
  );

async function scanNow(includeSafeChecks = false) {
  const scan = await api.must<{ id: string }>(
    202,
    'POST',
    `/projects/${project.id}/security-scans`,
    {
      ...as(),
      body: { environmentId: env(), includeSafeChecks },
    },
  );
  return vi.waitFor(
    async () => {
      const result = await api.must<{ status: string; checksRun: number }>(
        200,
        'GET',
        `/security-scans/${scan.id}`,
        as(),
      );
      expect(result.status).toBe('COMPLETED');
      return result;
    },
    { timeout: 10_000 },
  );
}

const SPEC = `
openapi: 3.1.0
info: { title: Shop }
components:
  securitySchemes:
    key: { type: apiKey, in: query, name: key }
paths:
  /orders:
    post:
      requestBody: { content: { application/json: {} } }
  /products:
    get: {}
`;

describe('scans', () => {
  it('turn a configuration report into findings, without anyone asking', async () => {
    expect((await score()).score).toBeNull();
    await report(weak());
    await vi.waitFor(async () => expect((await findings()).length).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    const found = await findings();
    expect(found.map((f) => f.ruleId).sort()).toEqual([
      'SEC-001',
      'SEC-002',
      'SEC-003',
      'SEC-004',
      'SEC-006',
      'SEC-010',
      'SEC-011',
      'SEC-014',
    ]);
    expect(found[0]).toMatchObject({ ruleId: 'SEC-006', severity: 'CRITICAL' });
    const result = await score();
    expect(result.score).toBeLessThanOrEqual(49);
    expect(result.checksRun + result.skipped.length).toBe(14);
    expect(result.skipped.map((s) => s.ruleId)).toContain('SEC-008');
  });

  it('close what was fixed, reopen what comes back, and leave decisions alone', async () => {
    await report(weak());
    await vi.waitFor(async () => expect((await findings()).length).toBe(8), { timeout: 10_000 });
    const [rateLimit] = await findings('&ruleId=SEC-004');
    await api.must(200, 'PATCH', `/security/findings/${rateLimit?.id}`, {
      ...as(),
      body: { status: 'ACCEPTED_RISK', note: 'Our gateway limits requests' },
    });
    const accepted = (await score()).score;

    await raw.securityScan.updateMany({
      where: { environmentId: env() },
      data: { createdAt: new Date(0) },
    });
    await report({ ...fixed(), plugins: [] });
    await vi.waitFor(async () => expect((await findings('&status=FIXED')).length).toBe(7), {
      timeout: 10_000,
    });
    expect((await findings('&ruleId=SEC-004'))[0]?.status).toBe('ACCEPTED_RISK');
    expect((await score()).score).toBe(100);
    expect(accepted).toBeLessThan(100);

    await report(weak());
    await scanNow();
    const reopened = await findings('&ruleId=SEC-006');
    expect(reopened).toMatchObject([{ status: 'OPEN', resolvedAt: null }]);
    expect(
      await raw.securityFinding.count({ where: { environmentId: env(), ruleId: 'SEC-006' } }),
    ).toBe(1);
  });

  it('do not close a finding whose check could not run', async () => {
    await api.must(201, 'POST', `/environments/${env()}/api-specs`, {
      ...as(),
      body: { content: SPEC },
    });
    await vi.waitFor(async () => expect((await findings('&ruleId=SEC-009')).length).toBe(1), {
      timeout: 10_000,
    });
    // Nothing new is known about the document, so its findings must stay open.
    await report(fixed());
    await scanNow();
    expect((await findings('&ruleId=SEC-009'))[0]?.status).toBe('OPEN');
    expect((await findings('&ruleId=SEC-010'))[0]?.status).toBe('OPEN');
  });

  it('compare the document with real traffic', async () => {
    await api.must(201, 'POST', `/environments/${env()}/api-specs`, {
      ...as(),
      body: { content: SPEC },
    });
    await storeBatch(appDb, {
      organizationId: org,
      environmentId: env(),
      apiKeyId: randomUUID(),
      batchId: randomUUID(),
      droppedCount: 0,
      receivedAt: new Date().toISOString(),
      events: [
        {
          occurredAt: new Date().toISOString(),
          method: 'GET',
          route: '/internal/stats',
          status: 200,
          durationMs: 3,
          errorCategory: 'NONE',
        },
      ],
    });
    await scanNow();
    const [undocumented] = await findings('&ruleId=SEC-013');
    expect(undocumented).toMatchObject({ severity: 'LOW', endpoint: { route: '/internal/stats' } });
  });
});

describe('safe checks', () => {
  const verify = async () => {
    const path = `/environments/${env()}/target`;
    const baseUrl = `https://${randomUUID()}.example.com`;
    const { target } = await api.must<{
      target: { verification: { fileUrl: string; fileContent: string } };
    }>(200, 'PUT', path, { ...as(), body: { baseUrl, healthPath: '/health' } });
    api.pages.set(target.verification.fileUrl, target.verification.fileContent);
    await api.must(200, 'POST', `${path}/verify`, {
      ...as(),
      body: { method: 'WELL_KNOWN_FILE', authorized: true },
    });
    return baseUrl;
  };

  it('need a verified host', async () => {
    await api.must(409, 'POST', `/projects/${project.id}/security-scans`, {
      ...as(),
      body: { environmentId: env(), includeSafeChecks: true },
    });
  });

  it('send at most five harmless requests, to that host only', async () => {
    const base = await verify();
    site.set(`${base}/health`, { status: 200, headers: { 'x-powered-by': 'PHP/8.1' } });
    site.set(`${base}/docs`, { status: 200, body: '<title>Swagger UI</title>' });
    requested.length = 0;
    const scan = await scanNow(true);
    expect(requested.length).toBeLessThanOrEqual(5);
    expect(requested.every((url) => new URL(url).hostname === new URL(base).hostname)).toBe(true);
    expect(scan.checksRun).toBeGreaterThan(0);
    const rules = (await findings()).map((f) => [f.ruleId, f.source]);
    expect(rules).toEqual(
      expect.arrayContaining([
        ['SEC-005', 'SAFE_HTTP_CHECK'],
        ['SEC-012', 'SAFE_HTTP_CHECK'],
        ['SEC-014', 'SAFE_HTTP_CHECK'],
      ]),
    );
  });
});

describe('findings', () => {
  it('need a reason to be accepted, and cannot be marked fixed by hand', async () => {
    await report(weak());
    await vi.waitFor(async () => expect((await findings()).length).toBe(8), { timeout: 10_000 });
    const [first] = await findings();
    const path = `/security/findings/${first?.id}`;
    await api.must(400, 'PATCH', path, { ...as(), body: { status: 'FALSE_POSITIVE' } });
    await api.must(400, 'PATCH', path, { ...as(), body: { status: 'FIXED' } });
    const viewer = await api.addMember(org, owner, 'VIEWER');
    await api.must(403, 'PATCH', path, {
      token: viewer.token,
      org,
      body: { status: 'ACKNOWLEDGED' },
    });
    const detail = await api.must<FindingDetail>(200, 'GET', path, as());
    expect(detail.remediation.length).toBeGreaterThan(20);
    expect(detail.evidence).toBeTypeOf('object');
  });

  it('raise one critical alert that closes once nothing critical is left', async () => {
    await report(weak());
    await vi.waitFor(async () => expect((await findings('&severity=CRITICAL')).length).toBe(1), {
      timeout: 10_000,
    });
    const ref = { organizationId: org, environmentId: env() };
    const first = await evaluateEnvironment(appDb, ref, 'http://localhost', new Date());
    expect(first.errors).toEqual([]);
    const alerts = await raw.alert.findMany({
      where: { environmentId: env(), category: 'SECURITY' },
    });
    expect(alerts).toMatchObject([{ status: 'OPEN', severity: 'CRITICAL' }]);
    expect(alerts[0]?.reason).toMatch(
      /Debug or internal endpoint is reachable.*GET \/debug\/config/,
    );

    const [critical] = await findings('&severity=CRITICAL');
    await api.must(200, 'PATCH', `/security/findings/${critical?.id}`, {
      ...as(),
      body: { status: 'FALSE_POSITIVE', note: 'Returns a fixed demo value' },
    });
    await evaluateEnvironment(appDb, ref, 'http://localhost', new Date());
    expect(await raw.alert.count({ where: { environmentId: env(), status: 'RESOLVED' } })).toBe(1);
  });
});

describe('uploads', () => {
  it('refuse a document that is not OpenAPI 3, and keep no example values', async () => {
    await api.must(400, 'POST', `/environments/${env()}/api-specs`, {
      ...as(),
      body: { content: 'swagger: "2.0"\npaths: {}' },
    });
    const content = `${SPEC}\n  /login:\n    post:\n      requestBody:\n        content:\n          application/json:\n            schema: { type: object, example: { password: planted-secret } }`;
    await api.must(201, 'POST', `/environments/${env()}/api-specs`, { ...as(), body: { content } });
    const stored = await raw.apiSpec.findFirstOrThrow({ where: { environmentId: env() } });
    expect(JSON.stringify(stored.document)).not.toContain('planted');
  });
});

describe('configuration reports', () => {
  it('are refused for another environment and forgotten while monitoring is off', async () => {
    const send = (environment: string) =>
      ingest.inject({
        method: 'POST',
        url: '/api/v1/ingestion/posture',
        headers: { authorization: `Bearer ${key}` },
        payload: { environment, sdk: { name: 't', version: '0' }, posture: weak() },
      });
    expect((await send('staging')).statusCode).toBe(409);
    await api.must(200, 'PATCH', `/environments/${env()}`, {
      ...as(),
      body: { monitoringEnabled: false },
    });
    expect((await send('production')).json()).toEqual({ accepted: false });
  });
});
