import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createClient, type PrismaClient } from '@sentinelapi/database';
import { createSystemDatabase, type SystemDatabase } from '@sentinelapi/database/system';
import type { IngestedEvent, Metrics, Project } from '@sentinelapi/shared';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createIngest } from '../src/create-ingest.js';
import { INGEST_QUEUE, storeBatch, type IngestJob } from '../src/modules/ingestion/index.js';
import { loadIngestConfig } from '../src/platform/config.js';
import { createWorker } from '../src/platform/jobs.js';
import { connectRedis, createWorkerRedis } from '../src/platform/redis.js';
import { startApi, type Account, type Api } from './harness.js';

type Ingest = Awaited<ReturnType<typeof createIngest>>;

let api: Api;
let ingest: Ingest;
let appDb: PrismaClient;
let raw: PrismaClient;
let systemDb: SystemDatabase;
let worker: Worker<IngestJob>;
let owner: Account;
let org: string;
let project: Project;
let key: string;
let keyId: string;

const startIngest = async (extra: Record<string, string> = {}) => {
  const services = inject('services');
  const app = await createIngest(
    loadIngestConfig({
      APP_ENV: 'test',
      APP_URL: 'http://localhost',
      PORT: '0',
      LOG_LEVEL: 'silent',
      DATABASE_URL_APP: services.databaseApp,
      DATABASE_URL_SYSTEM: services.databaseSystem,
      REDIS_QUEUE_URL: services.redis,
      REDIS_CACHE_URL: services.redis,
      ...extra,
    }),
  );
  await vi.waitFor(async () => expect((await app.inject('/health/ready')).statusCode).toBe(200));
  return app;
};

beforeAll(async () => {
  const services = inject('services');
  api = await startApi();
  ingest = await startIngest();
  appDb = createClient({ url: services.databaseApp, maxConnections: 8 });
  raw = createClient({ url: services.databaseSystem, maxConnections: 2 });
  systemDb = createSystemDatabase({ url: services.databaseSystem, maxConnections: 2 });
  await systemDb.ensureEventPartitions(new Date(), 1);
  const redis = createWorkerRedis(services.redis);
  connectRedis(redis, ingest.log);
  worker = createWorker<IngestJob>(INGEST_QUEUE, (job) => storeBatch(appDb, job.data), {
    redis,
    log: ingest.log,
    concurrency: 4,
  });
  owner = await api.createAccount();
  org = (await api.createOrganization(owner)).id;
});
afterAll(async () => {
  await worker.close();
  await ingest.close();
  await api.app.close();
  await Promise.all([appDb.$disconnect(), raw.$disconnect(), systemDb.close()]);
});

const environment = (type = 'PRODUCTION') =>
  project.environments.find((e) => e.type === type)?.id ?? '';

beforeEach(async () => {
  project = await api.createProject(org, owner);
  const created = await api.must<{ key: string; id: string }>(
    201,
    'POST',
    `/environments/${environment()}/api-keys`,
    { token: owner.token, org, body: { name: 'test' } },
  );
  key = created.key;
  keyId = created.id;
});

const event = (changes: Partial<IngestedEvent> = {}): IngestedEvent => ({
  occurredAt: new Date(Date.now() - 1000).toISOString(),
  method: 'GET',
  route: '/users/:id',
  status: 200,
  durationMs: 10,
  errorCategory: 'NONE',
  ...changes,
});

const batch = (events: object[], changes: object = {}) => ({
  batchId: randomUUID(),
  environment: 'production',
  sdk: { name: 'test', version: '0' },
  droppedCount: 0,
  events,
  ...changes,
});

const send = (body: object | Buffer, headers: Record<string, string> = {}, app = ingest) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/ingestion/events',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers },
    payload: body,
  });

const job = (events: IngestedEvent[], batchId = randomUUID()): IngestJob => ({
  organizationId: org,
  environmentId: environment(),
  apiKeyId: keyId,
  batchId,
  droppedCount: 0,
  receivedAt: new Date().toISOString(),
  events,
});

async function metrics(): Promise<Metrics> {
  const from = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const to = new Date(Date.now() + 60_000).toISOString();
  return api.must(
    200,
    'GET',
    `/projects/${project.id}/metrics?environmentId=${environment()}&from=${from}&to=${to}`,
    { token: owner.token, org },
  );
}

describe('from the SDK to the dashboard', () => {
  it('counts every kind of request as documented', async () => {
    const response = await send(
      batch([
        event(),
        event({ status: 302, durationMs: 20 }),
        event({ status: 404, errorCategory: 'NOT_FOUND', route: '__unmatched__' }),
        event({ status: 500, errorCategory: 'SERVER', durationMs: 900 }),
        event({ status: 499, errorCategory: 'ABORTED' }),
      ]),
    );
    expect([response.statusCode, response.json()]).toEqual([202, { accepted: 5, rejected: 0 }]);
    await vi.waitFor(async () => expect((await metrics()).totals.requests).toBe(5), 10_000);

    const { totals, series } = await metrics();
    expect(totals).toMatchObject({
      requests: 5,
      successful: 2,
      clientErrors: 1,
      failed: 2,
      errorRate: 0.4,
      avgMs: 190,
    });
    expect(totals.p99Ms).toBeLessThanOrEqual(900);
    expect(series.at(-1)?.status).toEqual({ '2xx': 1, '3xx': 1, '4xx': 1, '5xx': 1, aborted: 1 });

    const as = { token: owner.token, org };
    const events = await api.must<{ data: object[]; page: { nextCursor: string } }>(
      200,
      'GET',
      `/projects/${project.id}/events?environmentId=${environment()}&limit=3`,
      as,
    );
    expect(events.data).toHaveLength(3);
    const rest = await api.must<{ data: object[] }>(
      200,
      'GET',
      `/projects/${project.id}/events?environmentId=${environment()}&limit=3&cursor=${events.page.nextCursor}`,
      as,
    );
    expect(rest.data).toHaveLength(2);
    const failed = await api.must<{ data: object[] }>(
      200,
      'GET',
      `/projects/${project.id}/events?environmentId=${environment()}&failedOnly=true`,
      as,
    );
    expect(failed.data).toHaveLength(2);

    const health = await api.must<{ data: { type: string; state: string }[] }>(
      200,
      'GET',
      `/projects/${project.id}/health`,
      as,
    );
    expect(health.data.map((e) => [e.type, e.state])).toEqual([
      ['DEVELOPMENT', 'NO_DATA'],
      ['STAGING', 'NO_DATA'],
      ['PRODUCTION', 'HEALTHY'],
    ]);
  });

  it('counts exactly the last 24 hours in the health summary', async () => {
    await storeBatch(appDb, job([event()]));
    const recent = await raw.endpointMetric.findFirstOrThrow({
      where: { environmentId: environment() },
    });
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
    await raw.endpointMetric.createMany({
      data: [23, 25, 40, 50].map((hours) => ({ ...recent, bucketStart: hoursAgo(hours) })),
    });
    const health = await api.must<{ data: { summary: { requests: number } }[] }>(
      200,
      'GET',
      `/projects/${project.id}/health`,
      { token: owner.token, org },
    );
    expect(health.data[2]?.summary.requests).toBe(2);
  });

  it('accepts compressed batches', async () => {
    const body = gzipSync(JSON.stringify(batch([event()])));
    const response = await send(body, { 'content-encoding': 'gzip' });
    expect(response.json()).toEqual({ accepted: 1, rejected: 0 });
  });

  it('keeps the good events of a partly bad batch and says what was wrong', async () => {
    const day = 86_400_000;
    const response = await send(
      batch([
        event(),
        event({ status: 9999 }),
        { ...event(), body: 'secret' },
        event({ occurredAt: new Date(Date.now() - day - 60_000).toISOString() }),
        event({ occurredAt: new Date(Date.now() + 600_000).toISOString() }),
      ]),
    );
    expect(response.json()).toMatchObject({ accepted: 1, rejected: 4 });
    expect(response.json<{ firstError: string }>().firstError).toMatch(/^status:/);
  });
});

describe('who may send', () => {
  it('refuses missing, wrong and unknown keys in the same way', async () => {
    const last = key.endsWith('a') ? 'b' : 'a';
    for (const authorization of [
      '',
      'Bearer nonsense',
      `Bearer ${key.slice(0, -1)}${last}`,
      `Bearer snt_prod_AAAAAAAA_${'A'.repeat(43)}`,
      `Bearer ${owner.token}`,
    ]) {
      const response = await send(batch([]), { authorization });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ code: 'INVALID_API_KEY' });
    }
  });

  it.each([
    ['revoked', () => api.must(204, 'DELETE', `/api-keys/${keyId}`, { token: owner.token, org })],
    [
      'of a deleted project',
      () => api.must(204, 'DELETE', `/projects/${project.id}`, { token: owner.token, org }),
    ],
  ])('stops a key that is %s at once, although it was cached', async (_name, stop) => {
    expect((await send(batch([]))).statusCode).toBe(202);
    await stop();
    expect((await send(batch([]))).statusCode).toBe(401);
  });

  it('refuses a key of another environment and a tenant named in the body', async () => {
    expect((await send(batch([], { environment: 'staging' }))).json()).toMatchObject({
      code: 'ENVIRONMENT_MISMATCH',
    });
    expect((await send(batch([], { organizationId: org }))).statusCode).toBe(400);
  });

  it('cannot be used to read anything', async () => {
    const response = await api.call('GET', '/projects', { token: key, org });
    expect(response.statusCode).toBe(401);
  });

  it('accepts and forgets data while monitoring is switched off', async () => {
    await api.must(200, 'PATCH', `/environments/${environment()}`, {
      token: owner.token,
      org,
      body: { monitoringEnabled: false },
    });
    expect((await send(batch([event()]))).json()).toEqual({ accepted: 0, rejected: 0 });
  });
});

describe('overload and abuse', () => {
  it('stops unpacking a compression bomb at the limit', async () => {
    const bomb = gzipSync(Buffer.alloc(50 * 1024 * 1024, ' '));
    expect(bomb.length).toBeLessThan(100_000);
    expect((await send(bomb, { 'content-encoding': 'gzip' })).statusCode).toBe(413);
  });

  it('answers broken and unknown compression with a client error', async () => {
    const broken = await send(Buffer.from('not gzip'), { 'content-encoding': 'gzip' });
    expect(broken.statusCode).toBe(400);
    expect((await send(Buffer.from('x'), { 'content-encoding': 'br' })).statusCode).toBe(415);
  });

  it('refuses more than 500 events', async () => {
    const response = await send(batch(Array.from({ length: 501 }, () => ({}))));
    expect(response.statusCode).toBe(400);
  });

  it('tells SDKs to wait when the queue is full', async () => {
    await worker.pause();
    // A Redis database of its own, which no worker of any test empties.
    const queue = `${inject('services').redis}/7`;
    const full = await startIngest({ INGEST_MAX_QUEUE_DEPTH: '1', REDIS_QUEUE_URL: queue });
    try {
      expect((await send(batch([]), {}, full)).statusCode).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const response = await send(batch([]), {}, full);
      expect(response.statusCode).toBe(503);
      expect(response.headers['retry-after']).toBe('10');
    } finally {
      void worker.resume();
      await full.close();
    }
  });

  it('puts route names beyond the limit into one shared endpoint', async () => {
    await raw.endpoint.createMany({
      data: Array.from({ length: 999 }, (_, i) => ({
        organizationId: org,
        environmentId: environment(),
        method: 'GET',
        route: `/r/${i}`,
      })),
    });
    const events = ['a', 'b', 'c', 'd'].map((name) => event({ route: `/new/${name}` }));
    await storeBatch(appDb, job(events));
    await storeBatch(appDb, job([event({ route: '/new/e' }), event({ route: '/r/5' })]));
    const other = await raw.endpoint.findFirstOrThrow({
      where: { environmentId: environment(), route: '__other__' },
      include: { metrics: true },
    });
    expect(other.metrics.reduce((sum, row) => sum + row.requestCount, 0)).toBe(4);
    expect(await raw.endpoint.count({ where: { environmentId: environment() } })).toBe(1001);
  });
});

describe('saving batches', () => {
  it('counts a batch once, even when copies are saved at the same moment', async () => {
    const same = job([event(), event()]);
    const results = await Promise.all([1, 2, 3].map(() => storeBatch(appDb, same)));
    expect(results.sort()).toEqual(['duplicate', 'duplicate', 'stored']);
    expect(await storeBatch(appDb, same)).toBe('duplicate');
    expect((await metrics()).totals.requests).toBe(2);
  });

  it('loses nothing when many batches touch the same rows', async () => {
    const routes = ['/a', '/b', '/c', '/d', '/e'];
    const jobs = Array.from({ length: 30 }, (_, i) =>
      job([...routes.slice(i % 5), ...routes.slice(0, i % 5)].map((route) => event({ route }))),
    );
    await Promise.all(jobs.map((one) => storeBatch(appDb, one)));
    expect((await metrics()).totals.requests).toBe(150);
    const usage = await api.must<{ eventsIngested: number }>(
      200,
      'GET',
      `/organizations/${org}/usage`,
      { token: owner.token },
    );
    expect(usage.eventsIngested).toBeGreaterThanOrEqual(150);
  });

  it('saves nothing at all when a part fails', async () => {
    const broken = job([event(), event({ occurredAt: '2020-01-01T00:00:00Z' })]);
    await expect(storeBatch(appDb, broken)).rejects.toThrow();
    expect((await metrics()).totals.requests).toBe(0);
    expect(await raw.ingestionBatch.count({ where: { batchId: broken.batchId } })).toBe(0);
  });
});

describe('rollups and retention', () => {
  const rows = (granularity: 'HOUR' | 'DAY') =>
    raw.endpointMetric.findMany({
      where: { environmentId: environment(), granularity },
      orderBy: { bucketStart: 'asc' },
      select: { bucketStart: true, requestCount: true, durationMaxMs: true, latencyBuckets: true },
    });

  it('gives the same result however often it runs, with days split at midnight UTC', async () => {
    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    const at = (ms: number) => new Date(midnight.getTime() + ms).toISOString();
    await storeBatch(
      appDb,
      job([
        event({ occurredAt: at(-1), durationMs: 50 }),
        event({ occurredAt: at(-1), durationMs: 70 }),
        event({ occurredAt: at(0), durationMs: 5 }),
      ]),
    );
    const from = new Date(midnight.getTime() - 3_600_000);
    for (let run = 0; run < 2; run += 1) {
      await systemDb.rollUp('HOUR', from);
      await systemDb.rollUp('DAY', from);
      for (const granularity of ['HOUR', 'DAY'] as const) {
        const result = await rows(granularity);
        expect(result.map((row) => [row.requestCount, row.durationMaxMs])).toEqual([
          [2, 70],
          [1, 5],
        ]);
        expect(result[0]?.latencyBuckets.reduce((a, b) => a + b)).toBe(2);
      }
      expect((await rows('DAY')).map((row) => row.bucketStart.toISOString())).toEqual([
        at(-86_400_000),
        at(0),
      ]);
    }
  });

  it('deletes only what has expired', async () => {
    await storeBatch(appDb, job([event()]));
    const { endpointId } = await raw.endpointMetric.findFirstOrThrow({
      where: { environmentId: environment() },
    });
    const days = (n: number) => new Date(Date.now() - n * 86_400_000);
    const metric = (granularity: 'MINUTE' | 'HOUR' | 'DAY', age: number) => ({
      organizationId: org,
      environmentId: environment(),
      endpointId,
      granularity,
      bucketStart: days(age),
      requestCount: 1,
      durationSumMs: 1,
      durationMaxMs: 1,
      latencyBuckets: [],
    });
    await raw.endpointMetric.createMany({
      data: [
        metric('MINUTE', 2),
        metric('MINUTE', 4),
        metric('HOUR', 89),
        metric('HOUR', 91),
        metric('DAY', 390),
        metric('DAY', 400),
      ],
    });
    await raw.environment.update({ where: { id: environment() }, data: { rawRetentionDays: 1 } });
    const deleted = await systemDb.deleteExpired(new Date(Date.now() + 86_400_000 / 2));
    expect(deleted).toMatchObject({ minuteMetrics: 1, hourMetrics: 1, dayMetrics: 1 });
    expect(await raw.monitoringEvent.count({ where: { environmentId: environment() } })).toBe(1);
    await systemDb.deleteExpired(new Date(Date.now() + 2 * 86_400_000));
    expect(await raw.monitoringEvent.count({ where: { environmentId: environment() } })).toBe(0);
  });

  it('erases a deleted project completely, and only after the waiting time', async () => {
    await storeBatch(appDb, job([event()]));
    const id = environment();
    await api.must(204, 'DELETE', `/projects/${project.id}`, { token: owner.token, org });
    await systemDb.purgeDeleted(new Date(Date.now() - 60_000));
    expect(await raw.project.count({ where: { id: project.id } })).toBe(1);
    await systemDb.purgeDeleted(new Date(Date.now() + 1000));
    expect(await raw.project.count({ where: { id: project.id } })).toBe(0);
    expect(await raw.monitoringEvent.count({ where: { environmentId: id } })).toBe(0);
    expect(await raw.endpointMetric.count({ where: { environmentId: id } })).toBe(0);
  });
});
