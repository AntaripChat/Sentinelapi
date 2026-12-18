import { randomUUID } from 'node:crypto';
import { createClient, type PrismaClient } from '@sentinelapi/database';
import { can, ORG_ROLES, PERMISSIONS, type OrgRole, type Permission } from '@sentinelapi/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { DeclaredRoute } from '../src/platform/route-access.js';
import { PASSWORD, startApi, type Account, type Api, type Call } from './harness.js';

/** One organization with one of everything a route can address. */
interface Tenant {
  org: string;
  name: string;
  accounts: Record<OrgRole, Account>;
  /** Someone to demote, remove or invite without affecting the accounts above. */
  spareUserId: string;
  invitationId: string;
  projectId: string;
  environmentId: string;
  apiKeyId: string;
  endpointId: string;
  ruleId: string;
  alertId: string;
  channelId: string;
  targetUrl: string;
  findingId: string;
  scanId: string;
}

const RANGE = 'from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z';
const TARGET = { healthPath: '/health' };
const RULE = {
  name: 'Errors',
  type: 'ERROR_RATE',
  severity: 'HIGH',
  threshold: 0.1,
  windowSeconds: 300,
};
const CHANNEL = { type: 'EMAIL', name: 'Ops', recipients: ['ops@example.com'] };
const PREFERENCES = ['HEALTH', 'SECURITY', 'THREAT', 'ABUSE'].map((category) => ({
  category,
  inApp: true,
  email: false,
  minSeverity: 'HIGH',
}));

interface Case {
  /** Fills in the path with IDs of the given tenant. */
  path: (t: Tenant) => string;
  body?: (t: Tenant) => object;
  ok: number;
}

/**
 * One entry per tenant route. A route without an entry fails the first test below, so a new route
 * cannot be added without deciding how it is tested for isolation and permissions.
 */
const CASES: Record<string, Case> = {
  'GET /organizations/:id': { path: (t) => `/organizations/${t.org}`, ok: 200 },
  'PATCH /organizations/:id': {
    path: (t) => `/organizations/${t.org}`,
    body: () => ({ name: 'Renamed' }),
    ok: 200,
  },
  'DELETE /organizations/:id': {
    path: (t) => `/organizations/${t.org}`,
    body: (t) => ({ confirmName: t.name }),
    ok: 204,
  },
  'POST /organizations/:id/transfer-ownership': {
    path: (t) => `/organizations/${t.org}/transfer-ownership`,
    body: (t) => ({ userId: t.spareUserId, password: PASSWORD }),
    ok: 204,
  },
  'GET /organizations/:id/members': { path: (t) => `/organizations/${t.org}/members`, ok: 200 },
  'PATCH /organizations/:id/members/:userId': {
    path: (t) => `/organizations/${t.org}/members/${t.spareUserId}`,
    body: () => ({ role: 'DEVELOPER' }),
    ok: 204,
  },
  'DELETE /organizations/:id/members/:userId': {
    path: (t) => `/organizations/${t.org}/members/${t.spareUserId}`,
    ok: 204,
  },
  'GET /organizations/:id/invitations': {
    path: (t) => `/organizations/${t.org}/invitations`,
    ok: 200,
  },
  'POST /organizations/:id/invitations': {
    path: (t) => `/organizations/${t.org}/invitations`,
    body: () => ({ email: `${randomUUID()}@example.com`, role: 'VIEWER' }),
    ok: 201,
  },
  'DELETE /organizations/:id/invitations/:invitationId': {
    path: (t) => `/organizations/${t.org}/invitations/${t.invitationId}`,
    ok: 204,
  },
  'GET /organizations/:id/audit-logs': {
    path: (t) => `/organizations/${t.org}/audit-logs`,
    ok: 200,
  },
  'GET /projects': { path: () => '/projects', ok: 200 },
  'POST /projects': { path: () => '/projects', body: () => ({ name: 'New' }), ok: 201 },
  'GET /projects/:id': { path: (t) => `/projects/${t.projectId}`, ok: 200 },
  'PATCH /projects/:id': {
    path: (t) => `/projects/${t.projectId}`,
    body: () => ({ name: 'Renamed' }),
    ok: 200,
  },
  'DELETE /projects/:id': { path: (t) => `/projects/${t.projectId}`, ok: 204 },
  'PATCH /environments/:id': {
    path: (t) => `/environments/${t.environmentId}`,
    body: () => ({ rawRetentionDays: 3 }),
    ok: 200,
  },
  'GET /environments/:id/api-keys': {
    path: (t) => `/environments/${t.environmentId}/api-keys`,
    ok: 200,
  },
  'POST /environments/:id/api-keys': {
    path: (t) => `/environments/${t.environmentId}/api-keys`,
    body: () => ({ name: 'ci' }),
    ok: 201,
  },
  'DELETE /api-keys/:id': { path: (t) => `/api-keys/${t.apiKeyId}`, ok: 204 },
  'GET /organizations/:id/usage': { path: (t) => `/organizations/${t.org}/usage`, ok: 200 },
  'GET /projects/:id/metrics': {
    path: (t) => `/projects/${t.projectId}/metrics?environmentId=${t.environmentId}&${RANGE}`,
    ok: 200,
  },
  'GET /projects/:id/endpoints': {
    path: (t) => `/projects/${t.projectId}/endpoints?environmentId=${t.environmentId}&${RANGE}`,
    ok: 200,
  },
  'GET /projects/:id/health': { path: (t) => `/projects/${t.projectId}/health`, ok: 200 },
  'GET /projects/:id/events': {
    path: (t) => `/projects/${t.projectId}/events?environmentId=${t.environmentId}`,
    ok: 200,
  },
  'GET /endpoints/:id': { path: (t) => `/endpoints/${t.endpointId}`, ok: 200 },
  'PATCH /endpoints/:id': {
    path: (t) => `/endpoints/${t.endpointId}`,
    body: () => ({ isSensitive: true }),
    ok: 200,
  },
  'GET /environments/:id/target': {
    path: (t) => `/environments/${t.environmentId}/target`,
    ok: 200,
  },
  'PUT /environments/:id/target': {
    path: (t) => `/environments/${t.environmentId}/target`,
    body: (t) => ({ ...TARGET, baseUrl: t.targetUrl }),
    ok: 200,
  },
  'DELETE /environments/:id/target': {
    path: (t) => `/environments/${t.environmentId}/target`,
    ok: 204,
  },
  'POST /environments/:id/target/verify': {
    path: (t) => `/environments/${t.environmentId}/target/verify`,
    body: () => ({ method: 'WELL_KNOWN_FILE', authorized: true }),
    ok: 200,
  },
  'GET /environments/:id/uptime': {
    path: (t) => `/environments/${t.environmentId}/uptime?${RANGE}`,
    ok: 200,
  },
  'GET /alerts': { path: () => '/alerts', ok: 200 },
  'GET /alerts/:id': { path: (t) => `/alerts/${t.alertId}`, ok: 200 },
  'PATCH /alerts/:id': {
    path: (t) => `/alerts/${t.alertId}`,
    body: () => ({ status: 'ACKNOWLEDGED' }),
    ok: 200,
  },
  'GET /alert-rules': { path: (t) => `/alert-rules?projectId=${t.projectId}`, ok: 200 },
  'POST /alert-rules': {
    path: () => '/alert-rules',
    body: (t) => ({ ...RULE, projectId: t.projectId }),
    ok: 201,
  },
  'PATCH /alert-rules/:id': {
    path: (t) => `/alert-rules/${t.ruleId}`,
    body: () => ({ enabled: false }),
    ok: 200,
  },
  'DELETE /alert-rules/:id': { path: (t) => `/alert-rules/${t.ruleId}`, ok: 204 },
  'GET /notification-channels': { path: () => '/notification-channels', ok: 200 },
  'POST /notification-channels': {
    path: () => '/notification-channels',
    body: () => CHANNEL,
    ok: 201,
  },
  'PATCH /notification-channels/:id': {
    path: (t) => `/notification-channels/${t.channelId}`,
    body: () => ({ enabled: false }),
    ok: 200,
  },
  'DELETE /notification-channels/:id': {
    path: (t) => `/notification-channels/${t.channelId}`,
    ok: 204,
  },
  'POST /notification-channels/:id/test': {
    path: (t) => `/notification-channels/${t.channelId}/test`,
    ok: 204,
  },
  'GET /notifications': { path: () => '/notifications', ok: 200 },
  'POST /notifications/mark-read': {
    path: () => '/notifications/mark-read',
    body: () => ({}),
    ok: 204,
  },
  'GET /me/notification-preferences': { path: () => '/me/notification-preferences', ok: 200 },
  'PUT /me/notification-preferences': {
    path: () => '/me/notification-preferences',
    body: () => ({ data: PREFERENCES }),
    ok: 200,
  },
  'GET /projects/:id/security-scans': {
    path: (t) => `/projects/${t.projectId}/security-scans?environmentId=${t.environmentId}`,
    ok: 200,
  },
  'POST /projects/:id/security-scans': {
    path: (t) => `/projects/${t.projectId}/security-scans`,
    body: (t) => ({ environmentId: t.environmentId }),
    ok: 202,
  },
  'GET /security-scans/:id': { path: (t) => `/security-scans/${t.scanId}`, ok: 200 },
  'GET /projects/:id/findings': {
    path: (t) => `/projects/${t.projectId}/findings?environmentId=${t.environmentId}`,
    ok: 200,
  },
  'GET /security/findings/:id': { path: (t) => `/security/findings/${t.findingId}`, ok: 200 },
  'PATCH /security/findings/:id': {
    path: (t) => `/security/findings/${t.findingId}`,
    body: () => ({ status: 'ACKNOWLEDGED' }),
    ok: 200,
  },
  'GET /projects/:id/security-score': {
    path: (t) => `/projects/${t.projectId}/security-score?environmentId=${t.environmentId}`,
    ok: 200,
  },
  'GET /environments/:id/api-specs': {
    path: (t) => `/environments/${t.environmentId}/api-specs`,
    ok: 200,
  },
  'POST /environments/:id/api-specs': {
    path: (t) => `/environments/${t.environmentId}/api-specs`,
    body: () => ({ content: 'openapi: 3.1.0\ninfo: { title: x }\npaths: {}' }),
    ok: 201,
  },
};

/** Routes that name another tenant's record outside the path. They answer 404 as well. */
const FOREIGN_ID_ELSEWHERE = ['GET /alert-rules', 'POST /alert-rules'];

/** Routes whose permission is wider than who may really use them; the service narrows it. */
const NARROWED: Record<string, Permission> = {
  'DELETE /organizations/:id/members/:userId': 'member:write',
};

let api: Api;
let systemDb: PrismaClient;
let routes: (DeclaredRoute & { name: string; permission: Permission })[];

async function createTenant(): Promise<Tenant> {
  const owner = await api.createAccount('The OWNER');
  const organization = await api.createOrganization(owner);
  const org = organization.id;
  const [ADMIN, DEVELOPER, VIEWER, spare] = [
    await api.addMember(org, owner, 'ADMIN'),
    await api.addMember(org, owner, 'DEVELOPER'),
    await api.addMember(org, owner, 'VIEWER'),
    await api.addMember(org, owner, 'VIEWER'),
  ];
  const as = { token: owner.token, org };
  const invitation = await api.must<{ id: string }>(
    201,
    'POST',
    `/organizations/${org}/invitations`,
    {
      ...as,
      body: { email: `${randomUUID()}@example.com`, role: 'VIEWER' },
    },
  );
  const project = await api.createProject(org, owner);
  const environmentId = project.environments.find((e) => e.type === 'DEVELOPMENT')?.id ?? '';
  const key = await api.must<{ id: string }>(
    201,
    'POST',
    `/environments/${environmentId}/api-keys`,
    {
      ...as,
      body: { name: 'first' },
    },
  );
  const targetUrl = `https://${randomUUID()}.example.com`;
  const { target } = await api.must<{
    target: { verification: { fileUrl: string; fileContent: string } };
  }>(200, 'PUT', `/environments/${environmentId}/target`, {
    ...as,
    body: { ...TARGET, baseUrl: targetUrl },
  });
  api.pages.set(target.verification.fileUrl, target.verification.fileContent);
  const channel = await api.must<{ id: string }>(201, 'POST', '/notification-channels', {
    ...as,
    body: CHANNEL,
  });
  const rule = await api.must<{ id: string }>(201, 'POST', '/alert-rules', {
    ...as,
    body: { ...RULE, projectId: project.id, channelIds: [channel.id] },
  });
  const endpoint = await systemDb.endpoint.create({
    data: { organizationId: org, environmentId, method: 'GET', route: '/things' },
  });
  const alert = await systemDb.alert.create({
    data: {
      organizationId: org,
      environmentId,
      alertRuleId: rule.id,
      category: 'HEALTH',
      severity: 'HIGH',
      title: 'Errors',
      reason: 'Because',
      evidence: {},
      dedupeKey: randomUUID(),
    },
  });
  const scan = await systemDb.securityScan.create({
    data: {
      organizationId: org,
      environmentId,
      trigger: 'MANUAL',
      engineVersion: '1.0.0',
      status: 'COMPLETED',
    },
  });
  const finding = await systemDb.securityFinding.create({
    data: {
      organizationId: org,
      environmentId,
      lastScanId: scan.id,
      ruleId: 'SEC-004',
      fingerprint: new Uint8Array(32).fill(1),
      title: 'No rate limiting was observed',
      severity: 'MEDIUM',
      source: 'SDK_POSTURE',
      description: 'd',
      impact: 'i',
      remediation: 'r',
      evidence: {},
    },
  });
  return {
    org,
    name: organization.name,
    accounts: { OWNER: owner, ADMIN, DEVELOPER, VIEWER },
    spareUserId: spare.id,
    invitationId: invitation.id,
    projectId: project.id,
    environmentId,
    apiKeyId: key.id,
    endpointId: endpoint.id,
    ruleId: rule.id,
    alertId: alert.id,
    channelId: channel.id,
    targetUrl,
    findingId: finding.id,
    scanId: scan.id,
  };
}

/** Everything stored for a tenant, to prove that an attack changed nothing. */
async function snapshot(t: Tenant): Promise<string> {
  const where = { organizationId: t.org };
  return JSON.stringify(
    await Promise.all([
      systemDb.organization.findUnique({ where: { id: t.org } }),
      systemDb.organizationMember.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.invitation.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.project.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.environment.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.aPIKey.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.endpoint.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.monitoredTarget.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.alertRule.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.alertRuleChannel.findMany({ where, orderBy: { alertRuleId: 'asc' } }),
      systemDb.alert.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.notificationChannel.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.notificationPreference.findMany({ where }),
      systemDb.securityFinding.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.securityScan.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.apiSpec.findMany({ where, orderBy: { id: 'asc' } }),
      systemDb.auditLog.count({ where }),
    ]),
  );
}

const call = (name: string, target: Tenant, options: Call) => {
  const testCase = CASES[name];
  if (!testCase) throw new Error(`no case for ${name}`);
  const body = testCase.body?.(target);
  return api.call(name.split(' ')[0] ?? '', testCase.path(target), {
    ...options,
    ...(body && { body }),
  });
};

beforeAll(async () => {
  api = await startApi();
  systemDb = createClient({ url: inject('services').databaseSystem, maxConnections: 3 });
  routes = api.app.declaredRoutes.flatMap((route) =>
    typeof route.access === 'object' && route.method !== 'HEAD'
      ? [
          {
            ...route,
            name: `${route.method} ${route.url.replace('/api/v1', '')}`,
            permission: route.access.permission,
          },
        ]
      : [],
  );
});
afterAll(async () => {
  await api.app.close();
  await systemDb.$disconnect();
});

describe('coverage', () => {
  it('has a case for every tenant route that the server registered', () => {
    expect(routes.length).toBeGreaterThan(0);
    expect(Object.keys(CASES).sort()).toEqual(routes.map((r) => r.name).sort());
  });

  it('lists every route that can be used without being a member', () => {
    const open = api.app.declaredRoutes
      .filter((r) => typeof r.access === 'string' && r.access !== 'internal' && r.method !== 'HEAD')
      .map((r) => `${r.access as string} ${r.method} ${r.url.replace('/api/v1', '')}`);
    // A change here is a security decision, so it has to be made on purpose.
    expect(open.sort()).toEqual([
      'public GET /openapi.json',
      'public POST /auth/forgot-password',
      'public POST /auth/login',
      'public POST /auth/logout',
      'public POST /auth/refresh',
      'public POST /auth/register',
      'public POST /auth/resend-verification',
      'public POST /auth/reset-password',
      'public POST /auth/verify-email',
      'user DELETE /me',
      'user DELETE /me/sessions/:id',
      'user GET /me',
      'user GET /me/sessions',
      'user GET /organizations',
      'user PATCH /me',
      'user POST /invitations/accept',
      'user POST /me/change-password',
      'user POST /organizations',
    ]);
  });
});

// The second run connects with a role that row-level security does not apply to. It passes only if
// the application layer is complete by itself. The test after it proves the reverse.
describe.each([
  ['with both layers', false],
  ['with the application layer alone', true],
])('tenant isolation %s', (_name, bypassRowSecurity) => {
  let a: Tenant;
  let b: Tenant;
  let usual: Api;
  beforeAll(async () => {
    usual = api;
    api = await startApi({ bypassRowSecurity });
    [a, b] = [await createTenant(), await createTenant()];
  });
  afterAll(async () => {
    await api.app.close();
    api = usual;
  });

  it('answers 404 for another tenant’s IDs, on every route, and changes nothing', async () => {
    const before = await snapshot(b);
    const attacker = a.accounts.OWNER;
    for (const { name, url } of routes) {
      // Own organization in the header, IDs from the other tenant in the path.
      const response = await call(name, b, { token: attacker.token, org: a.org });
      const hasForeignId = url.includes(':') || FOREIGN_ID_ELSEWHERE.includes(name);
      if (hasForeignId) {
        expect(response.statusCode, name).toBe(404);
      } else {
        for (const id of [b.projectId, b.alertId, b.channelId, b.findingId]) {
          expect(response.body, name).not.toContain(id);
        }
      }
    }
    expect(await snapshot(b)).toBe(before);
  });

  it('answers 404 when the header names an organization the user is not in', async () => {
    const before = await snapshot(b);
    for (const { name } of routes) {
      const response = await call(name, b, { token: a.accounts.OWNER.token, org: b.org });
      expect(response.statusCode, name).toBe(404);
    }
    expect(await snapshot(b)).toBe(before);
  });

  it('reaches nested IDs only through their own organization', async () => {
    const mixed: Tenant = { ...b, org: a.org };
    for (const name of [
      'PATCH /organizations/:id/members/:userId',
      'DELETE /organizations/:id/members/:userId',
      'DELETE /organizations/:id/invitations/:invitationId',
      'POST /organizations/:id/transfer-ownership',
    ]) {
      const response = await call(name, mixed, { token: a.accounts.OWNER.token });
      expect(response.statusCode, name).toBe(404);
    }
    // The failed transfer must not have left organization A without an owner.
    expect(
      await systemDb.organizationMember.count({ where: { organizationId: a.org, role: 'OWNER' } }),
    ).toBe(1);
  });

  it('needs sign-in on every tenant route', async () => {
    for (const { name } of routes) {
      expect((await call(name, b, { org: b.org })).statusCode, name).toBe(401);
    }
  });

  it('refuses a missing or malformed organization header', async () => {
    const { token } = a.accounts.OWNER;
    for (const org of [undefined, 'not-an-id', `${a.org},${b.org}`]) {
      const response = await api.call('GET', '/projects', { token, ...(org && { org }) });
      expect(response.statusCode).toBe(400);
    }
  });

  it('ends access at once when someone is removed or the organization is deleted', async () => {
    const t = await createTenant();
    const { OWNER, VIEWER } = t.accounts;
    await api.must(200, 'GET', '/projects', { token: VIEWER.token, org: t.org });
    await api.must(204, 'DELETE', `/organizations/${t.org}/members/${VIEWER.id}`, {
      token: OWNER.token,
    });
    await api.must(404, 'GET', '/projects', { token: VIEWER.token, org: t.org });
    await api.must(204, 'DELETE', `/organizations/${t.org}`, {
      token: OWNER.token,
      body: { confirmName: t.name },
    });
    await api.must(404, 'GET', '/projects', { token: OWNER.token, org: t.org });
  });
});

describe('tenant isolation with row-level security alone', () => {
  it('still holds when the application forgets to filter', async () => {
    const [a, b] = [await createTenant(), await createTenant()];
    const appDb = createClient({ url: inject('services').databaseApp, maxConnections: 1 });
    try {
      // A plain transaction without the automatic filter, and queries without any WHERE.
      const inside = await appDb.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.org_id', ${a.org}, true)`;
        return {
          rows: [
            ...(await tx.project.findMany()),
            ...(await tx.organizationMember.findMany()),
            ...(await tx.aPIKey.findMany()),
          ],
          stolen: await tx.project.updateMany({ where: { id: b.projectId }, data: { name: 'x' } }),
        };
      });
      expect(inside.rows.length).toBeGreaterThan(0);
      for (const row of inside.rows) expect(row.organizationId).toBe(a.org);
      expect(inside.stolen.count).toBe(0);
      // The same connection afterwards: the tenant must be gone.
      expect(await appDb.project.findMany()).toEqual([]);
    } finally {
      await appDb.$disconnect();
    }
  });
});

describe('roles and permissions', () => {
  it.each(ORG_ROLES)('gives %s exactly the routes of the matrix', async (role) => {
    const destructive = (name: string) =>
      name.startsWith('DELETE') || name.includes('transfer-ownership');
    // Destructive routes last, the organization itself at the very end.
    const ordered = [...routes].sort(
      (x, y) =>
        Number(destructive(x.name)) - Number(destructive(y.name)) ||
        Number(x.name === 'DELETE /organizations/:id') -
          Number(y.name === 'DELETE /organizations/:id'),
    );
    let tenant = await createTenant();
    for (const { name, permission } of ordered) {
      const allowed = can(role, NARROWED[name] ?? permission);
      const response = await call(name, tenant, {
        token: tenant.accounts[role].token,
        org: tenant.org,
      });
      const expected = allowed ? CASES[name]?.ok : 403;
      expect(response.statusCode, `${role} ${name}: ${response.body}`).toBe(expected);
      if (allowed && destructive(name)) tenant = await createTenant();
    }
  });

  it('matches the documented matrix', () => {
    const matrix = PERMISSIONS.map(
      (p) => `${p}: ${ORG_ROLES.filter((role) => can(role, p)).join(' ')}`,
    );
    expect(matrix).toMatchInlineSnapshot(`
      [
        "project:read: OWNER ADMIN DEVELOPER VIEWER",
        "alert:ack: OWNER ADMIN DEVELOPER",
        "finding:update: OWNER ADMIN DEVELOPER",
        "scan:run: OWNER ADMIN DEVELOPER",
        "ai:use: OWNER ADMIN DEVELOPER",
        "report:create: OWNER ADMIN DEVELOPER",
        "alert_rule:write: OWNER ADMIN DEVELOPER",
        "api_key:write: OWNER ADMIN DEVELOPER",
        "api_key:write_production: OWNER ADMIN",
        "project:write: OWNER ADMIN",
        "channel:write: OWNER ADMIN",
        "member:write: OWNER ADMIN",
        "org:read_admin: OWNER ADMIN",
        "org:write: OWNER ADMIN",
        "org:delete: OWNER",
      ]
    `);
  });
});
