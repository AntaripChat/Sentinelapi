import { createClient, type AlertRuleType, type PrismaClient } from '@sentinelapi/database';
import { createSystemDatabase, type SystemDatabase } from '@sentinelapi/database/system';
import type { Alert, Project } from '@sentinelapi/shared';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { evaluateEnvironment } from '../src/modules/detection/index.js';
import { storeBatch } from '../src/modules/ingestion/index.js';
import { deliver } from '../src/modules/notifications/index.js';
import { checkTarget } from '../src/modules/uptime/index.js';
import type { EmailMessage } from '../src/modules/email/index.js';
import { SafeHttpError, type SafeHttpClient } from '../src/platform/safe-http.js';
import { startApi, type Account, type Api } from './harness.js';

const MINUTE = 60_000;
let api: Api;
let appDb: PrismaClient;
let raw: PrismaClient;
let systemDb: SystemDatabase;
let owner: Account;
let org: string;
let project: Project;
let environmentId: string;
/** Every test moves its own clock. It starts on a full minute, a little in the past. */
let clock: number;

beforeAll(async () => {
  const services = inject('services');
  api = await startApi();
  appDb = createClient({ url: services.databaseApp, maxConnections: 5 });
  raw = createClient({ url: services.databaseSystem, maxConnections: 2 });
  systemDb = createSystemDatabase({ url: services.databaseSystem, maxConnections: 2 });
  await systemDb.ensureEventPartitions(new Date(), 1);
});
afterAll(async () => {
  await api.app.close();
  await Promise.all([appDb.$disconnect(), raw.$disconnect(), systemDb.close()]);
});
beforeEach(async () => {
  owner = await api.createAccount();
  org = (await api.createOrganization(owner)).id;
  project = await api.createProject(org, owner, 'Shop');
  environmentId = project.environments.find((e) => e.type === 'PRODUCTION')?.id ?? '';
  clock = Math.floor(Date.now() / MINUTE) * MINUTE - 120 * MINUTE;
});

const as = () => ({ token: owner.token, org });

/** One minute of traffic, saved the way the real worker does it. */
async function traffic(requests: number, failed: number, durationMs = 20) {
  const occurredAt = new Date(clock + 1000).toISOString();
  await storeBatch(appDb, {
    organizationId: org,
    environmentId,
    apiKeyId: randomUUID(),
    batchId: randomUUID(),
    droppedCount: 0,
    receivedAt: occurredAt,
    events: Array.from({ length: requests }, (_, i) => ({
      occurredAt,
      method: 'GET',
      route: '/x',
      status: i < failed ? 500 : 200,
      durationMs,
      errorCategory: i < failed ? ('SERVER' as const) : ('NONE' as const),
    })),
  });
}

/** Moves one minute ahead and runs the check that a worker would run then. */
async function evaluate() {
  clock += MINUTE;
  const ref = { organizationId: org, environmentId };
  const now = new Date(clock + 30_000);
  const result = await evaluateEnvironment(appDb, ref, 'http://localhost', now);
  expect(result.errors).toEqual([]);
  return result.notificationIds;
}

const alerts = async (query = '') =>
  (await api.must<{ data: Alert[] }>(200, 'GET', `/alerts${query}`, as())).data;
const only = (type: AlertRuleType) =>
  raw.alertRule.updateMany({
    where: { projectId: project.id, type: { not: type } },
    data: { enabled: false },
  });

describe('error rate', () => {
  beforeEach(() => only('ERROR_RATE'));

  it('opens one alert with its reason, keeps it while it lasts, and closes it after recovery', async () => {
    await traffic(100, 20);
    expect(await evaluate()).toHaveLength(1);
    const [alert] = await alerts();
    expect(alert).toMatchObject({
      status: 'OPEN',
      severity: 'HIGH',
      title: 'High error rate (Shop, production)',
      reason: '20 of 100 requests failed in the last 5 minutes (20%, limit 5%).',
    });

    await traffic(100, 20);
    expect(await evaluate()).toEqual([]);
    expect(await alerts()).toHaveLength(1);

    // Healthy traffic; after five minutes the bad ones have left the window.
    const sent: string[] = [];
    let checks = 0;
    while ((await alerts())[0]?.status !== 'RESOLVED') {
      await traffic(100, 0);
      sent.push(...(await evaluate()));
      checks += 1;
      expect(checks).toBeLessThan(12);
    }
    expect(checks).toBeGreaterThanOrEqual(3);
    expect(sent).toHaveLength(1);
    expect((await alerts())[0]).toMatchObject({ resolvedAutomatically: true });
  });

  it('stays quiet at the limit and with too few requests', async () => {
    await traffic(100, 5);
    await evaluate();
    expect(await alerts()).toEqual([]);
    await traffic(5, 5);
    clock += 10 * MINUTE;
    await traffic(19, 19);
    await evaluate();
    expect(await alerts()).toEqual([]);
  });

  it('does not open a second alert during the cooldown', async () => {
    await traffic(100, 50);
    await evaluate();
    const [first] = await alerts();
    await api.must(200, 'PATCH', `/alerts/${first?.id}`, { ...as(), body: { status: 'RESOLVED' } });
    await raw.alert.update({
      where: { id: first?.id ?? '' },
      data: { resolvedAt: new Date(clock) },
    });
    await evaluate();
    expect(await alerts()).toHaveLength(1);
    clock += 15 * MINUTE;
    await traffic(100, 50);
    await evaluate();
    expect(await alerts('?status=OPEN')).toHaveLength(1);
    expect(await alerts()).toHaveLength(2);
  });

  it('opens a single alert when two workers check at the same time', async () => {
    await traffic(100, 50);
    clock += MINUTE;
    const now = new Date(clock + 30_000);
    const ref = { organizationId: org, environmentId };
    const results = await Promise.all(
      [1, 2, 3].map(() => evaluateEnvironment(appDb, ref, 'http://localhost', now)),
    );
    expect(results.flatMap((result) => result.notificationIds)).toHaveLength(1);
    expect(await alerts()).toHaveLength(1);
  });
});

describe('latency', () => {
  it('compares the 95th percentile with the limit', async () => {
    await only('LATENCY_P95');
    await traffic(100, 0, 900);
    await evaluate();
    expect(await alerts()).toEqual([]);
    await traffic(300, 0, 3000);
    await evaluate();
    expect((await alerts())[0]?.reason).toMatch(/took longer than \d+ ms.*limit 1000 ms/);
  });
});

describe('downtime', () => {
  const target = (answer: () => ReturnType<SafeHttpClient['get']>): SafeHttpClient => ({
    assertAllowed: () => Promise.resolve(),
    get: answer,
  });
  const up = target(() => Promise.resolve({ status: 200, latencyMs: 5, headers: {}, body: '' }));
  const unavailable = target(() =>
    Promise.resolve({ status: 503, latencyMs: 5, headers: {}, body: '' }),
  );
  const gone = target(() => Promise.reject(new SafeHttpError('connection')));
  const check = async (http: SafeHttpClient) => {
    await checkTarget(appDb, http, { organizationId: org, environmentId }, new Date(clock));
    return evaluate();
  };

  beforeEach(async () => {
    await only('DOWNTIME');
    const path = `/environments/${environmentId}/target`;
    const body = { baseUrl: `https://${randomUUID()}.example.com/ignored`, healthPath: '/health' };
    const { target: saved } = await api.must<{
      target: { verification: { fileUrl: string; fileContent: string } };
    }>(200, 'PUT', path, { ...as(), body });
    const verify = { ...as(), body: { method: 'WELL_KNOWN_FILE', authorized: true } };
    await api.must(409, 'POST', `${path}/verify`, verify);
    api.pages.set(saved.verification.fileUrl, 'something else');
    await api.must(409, 'POST', `${path}/verify`, verify);
    api.pages.set(saved.verification.fileUrl, `${saved.verification.fileContent}\n`);
    await api.must(200, 'POST', `${path}/verify`, verify);
  });

  it('needs two failures in a row and ends when checks succeed again', async () => {
    await check(up);
    await check(gone);
    await check(up);
    await check(gone);
    expect(await alerts()).toEqual([]);
    await check(unavailable);
    expect((await alerts())[0]?.reason).toContain('answered with status 503');
    const health = await api.must<{ data: { state: string; uptime: number | null }[] }>(
      200,
      'GET',
      `/projects/${project.id}/health`,
      as(),
    );
    expect(health.data[2]).toMatchObject({ state: 'DOWN', uptime: 0.4 });
    await check(up);
    expect((await alerts())[0]?.status).toBe('OPEN');
    await check(up);
    expect((await alerts())[0]?.status).toBe('RESOLVED');
  });

  it('never calls a host that is not verified', async () => {
    const path = `/environments/${environmentId}/target`;
    const body = { baseUrl: 'https://someone-else.example.com', healthPath: '/health' };
    const changed = await api.must<{ target: { verifiedAt: string | null } }>(200, 'PUT', path, {
      ...as(),
      body,
    });
    expect(changed.target.verifiedAt).toBeNull();
    let calls = 0;
    await check(target(() => Promise.reject(new Error(`called ${(calls += 1)} times`))));
    expect(calls).toBe(0);
    const due = await systemDb.listDueTargets(new Date(clock));
    expect(due.map((ref) => ref.environmentId)).not.toContain(environmentId);
  });

  it('needs the statement that monitoring is allowed', async () => {
    await api.must(400, 'POST', `/environments/${environmentId}/target/verify`, {
      ...as(),
      body: { method: 'DNS_TXT', authorized: false },
    });
  });
});

describe('dropped traffic', () => {
  it('is silent without a week of history and then compares with the same hour', async () => {
    await only('VOLUME_CHANGE');
    await raw.alertRule.updateMany({
      where: { projectId: project.id, type: 'VOLUME_CHANGE' },
      data: { enabled: true },
    });
    await traffic(10, 0);
    const { endpointId } = await raw.endpointMetric.findFirstOrThrow({ where: { environmentId } });
    clock = Math.floor(clock / 3_600_000) * 3_600_000 + 3_600_000 + 9 * MINUTE;
    const lastHour = Math.floor(clock / 3_600_000) * 3_600_000 - 3_600_000;
    const addDay = (day: number) =>
      raw.endpointMetric.create({
        data: {
          organizationId: org,
          environmentId,
          endpointId,
          granularity: 'HOUR',
          bucketStart: new Date(lastHour - day * 86_400_000),
          requestCount: 1000,
          durationSumMs: 1,
          durationMaxMs: 1,
          latencyBuckets: [],
        },
      });
    for (const day of [1, 2, 3, 4, 5, 6]) await addDay(day);
    await evaluate();
    expect((await alerts()).map((alert) => alert.reason)).toEqual([]);
    await addDay(7);
    await evaluate();
    expect((await alerts())[0]?.reason).toContain('had 1000 on average');
  });
});

describe('notifications', () => {
  beforeEach(() => only('ERROR_RATE'));
  const pending = () =>
    raw.notification.findMany({ where: { organizationId: org, type: 'EMAIL' } });
  const send = (id: string, inbox: EmailMessage[], last = false) =>
    deliver(
      appDb,
      (message) => {
        inbox.push(message);
        return Promise.resolve();
      },
      { organizationId: org, notificationId: id },
      last,
    );

  it('reach members by preference, and shared addresses of the rule', async () => {
    const quiet = await api.addMember(org, owner, 'VIEWER');
    const data = ['HEALTH', 'SECURITY', 'THREAT', 'ABUSE'].map((category) => ({
      category,
      inApp: true,
      email: true,
      minSeverity: 'CRITICAL',
    }));
    await api.must(200, 'PUT', '/me/notification-preferences', {
      token: quiet.token,
      org,
      body: { data },
    });
    const channel = await api.must<{ id: string }>(201, 'POST', '/notification-channels', {
      ...as(),
      body: { type: 'EMAIL', name: 'Ops', recipients: ['ops@example.com', 'boss@example.com'] },
    });
    const rules = await api.must<{ data: { id: string; type: string }[] }>(
      200,
      'GET',
      `/alert-rules?projectId=${project.id}`,
      as(),
    );
    const rule = rules.data.find((r) => r.type === 'ERROR_RATE');
    await api.must(200, 'PATCH', `/alert-rules/${rule?.id}`, {
      ...as(),
      body: { channelIds: [channel.id] },
    });

    await traffic(100, 50);
    const ids = await evaluate();
    const inbox: EmailMessage[] = [];
    for (const id of ids) await send(id, inbox);
    expect(inbox.map((m) => m.to).sort()).toEqual(
      ['boss@example.com', 'ops@example.com', owner.email].sort(),
    );
    expect(inbox[0]?.subject).toBe('High error rate (Shop, production)');
    expect(inbox[0]?.text).toContain('50 of 100 requests failed');
    for (const id of ids) await send(id, inbox);
    expect(inbox).toHaveLength(3);

    const list = (token: string) =>
      api.must<{ unread: number; data: object[] }>(200, 'GET', '/notifications', { token, org });
    expect(await list(owner.token)).toMatchObject({ unread: 1 });
    expect(await list(quiet.token)).toMatchObject({ unread: 0, data: [] });
    await api.must(204, 'POST', '/notifications/mark-read', { ...as(), body: {} });
    expect(await list(owner.token)).toMatchObject({ unread: 0 });
  });

  it('are found again when their job was lost, and end as failed after the last attempt', async () => {
    await traffic(100, 50);
    await evaluate();
    const [notification] = await pending();
    const waiting = await systemDb.listWaitingNotifications(new Date(Date.now() + 1000));
    expect(waiting.find((group) => group.organizationId === org)?.ids).toEqual([notification?.id]);

    const broken = () => Promise.reject(Object.assign(new Error('no'), { code: 'ECONNREFUSED' }));
    const job = { organizationId: org, notificationId: notification?.id ?? '' };
    await expect(deliver(appDb, broken, job, false)).rejects.toThrow();
    expect((await pending())[0]).toMatchObject({ status: 'PENDING', attempts: 1 });
    await expect(deliver(appDb, broken, job, true)).rejects.toThrow();
    expect((await pending())[0]).toMatchObject({ status: 'FAILED', lastErrorCode: 'ECONNREFUSED' });
  });

  it('show addresses of a channel only to people who may change it', async () => {
    const viewer = await api.addMember(org, owner, 'VIEWER');
    await api.must(201, 'POST', '/notification-channels', {
      ...as(),
      body: { type: 'EMAIL', name: 'Ops', recipients: ['ops@example.com'] },
    });
    const seen = await api.call('GET', '/notification-channels', { token: viewer.token, org });
    expect(seen.body).not.toContain('ops@example.com');
  });
});

describe('rules', () => {
  it('refuse numbers that make no sense for their type, also when changed later', async () => {
    const rule = { projectId: project.id, name: 'Errors', type: 'ERROR_RATE', severity: 'HIGH' };
    const create = (changes: object) =>
      api.call('POST', '/alert-rules', { ...as(), body: { ...rule, ...changes } });
    expect((await create({ threshold: 5, windowSeconds: 300 })).statusCode).toBe(400);
    expect((await create({ threshold: 0.1, windowSeconds: 7 })).statusCode).toBe(400);
    const created = await create({ threshold: 0.1, windowSeconds: 300 });
    expect(created.statusCode).toBe(201);
    const { id } = created.json<{ id: string }>();
    await api.must(400, 'PATCH', `/alert-rules/${id}`, { ...as(), body: { threshold: 500 } });
  });

  it('close their alerts when deleted, and an alert cannot be reopened', async () => {
    await only('ERROR_RATE');
    await traffic(100, 50);
    await evaluate();
    const [alert] = await alerts();
    await api.must(204, 'DELETE', `/alert-rules/${alert?.ruleId}`, as());
    expect((await alerts())[0]?.status).toBe('RESOLVED');
    await api.must(409, 'PATCH', `/alerts/${alert?.id}`, {
      ...as(),
      body: { status: 'ACKNOWLEDGED' },
    });
  });
});
