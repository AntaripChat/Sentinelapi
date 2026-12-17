import { randomUUID } from 'node:crypto';
import { createClient, type PrismaClient } from '@sentinelapi/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PASSWORD, startApi, type Account, type Api } from './harness.js';

let api: Api;
let db: PrismaClient;
let owner: Account;
let org: { id: string; name: string; slug: string };
beforeAll(async () => {
  api = await startApi();
  db = createClient({ url: inject('services').databaseSystem, maxConnections: 1 });
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
});

const fresh = async () => {
  owner = await api.createAccount();
  org = await api.createOrganization(owner);
};

describe('member rules', () => {
  beforeAll(fresh);

  it('keeps admins away from the owner, other admins and themselves', async () => {
    const admin = await api.addMember(org.id, owner, 'ADMIN');
    const other = await api.addMember(org.id, owner, 'ADMIN');
    const token = admin.token;
    const member = (id: string) => `/organizations/${org.id}/members/${id}`;
    for (const id of [owner.id, other.id, admin.id]) {
      await api.must(403, 'PATCH', member(id), { token, body: { role: 'VIEWER' } });
    }
    await api.must(403, 'DELETE', member(owner.id), { token });
    await api.must(403, 'DELETE', member(other.id), { token });
    await api.must(400, 'PATCH', member(other.id), { token, body: { role: 'OWNER' } });
    await api.must(400, 'POST', `/organizations/${org.id}/invitations`, {
      token,
      body: { email: 'x@example.com', role: 'OWNER' },
    });
    await api.must(204, 'DELETE', member(admin.id), { token });
  });

  it('applies a new role to the very next request', async () => {
    const person = await api.addMember(org.id, owner, 'ADMIN');
    const create = { token: person.token, org: org.id, body: { name: 'Shop' } };
    await api.must(201, 'POST', '/projects', create);
    await api.must(204, 'PATCH', `/organizations/${org.id}/members/${person.id}`, {
      token: owner.token,
      body: { role: 'VIEWER' },
    });
    await api.must(403, 'POST', '/projects', create);
  });

  it('transfers ownership with the password, and always has one owner', async () => {
    const next = await api.addMember(org.id, owner, 'VIEWER');
    const path = `/organizations/${org.id}/transfer-ownership`;
    const body = { userId: next.id, password: PASSWORD };
    await api.must(409, 'DELETE', `/organizations/${org.id}/members/${owner.id}`, {
      token: owner.token,
    });
    await api.must(403, 'POST', path, {
      token: owner.token,
      body: { ...body, password: 'wrong-password' },
    });
    await api.must(204, 'POST', path, { token: owner.token, body });
    const owners = await db.organizationMember.findMany({
      where: { organizationId: org.id, role: 'OWNER' },
    });
    expect(owners.map((o) => o.userId)).toEqual([next.id]);
  });
});

describe('invitations', () => {
  beforeAll(fresh);
  const invite = (email: string, token = owner.token) =>
    api.must(201, 'POST', `/organizations/${org.id}/invitations`, {
      token,
      body: { email, role: 'DEVELOPER' },
    });
  const accept = (account: Account, token: string) =>
    api.call('POST', '/invitations/accept', { token: account.token, body: { token } });

  it('works once, only for the invited address', async () => {
    const [invited, stranger] = [await api.createAccount(), await api.createAccount()];
    await invite(invited.email);
    const token = api.lastToken(invited.email);
    expect((await accept(stranger, token)).statusCode).toBe(404);
    expect((await accept(invited, token)).json()).toMatchObject({ role: 'DEVELOPER' });
    expect((await accept(invited, token)).statusCode).toBe(404);
  });

  it('stops working after 7 days, when replaced, or when the inviter loses the right', async () => {
    const invited = await api.createAccount();
    await invite(invited.email);
    const replaced = api.lastToken(invited.email);
    await invite(invited.email);
    expect((await accept(invited, replaced)).statusCode).toBe(404);

    const admin = await api.addMember(org.id, owner, 'ADMIN');
    await invite(invited.email, admin.token);
    await api.must(204, 'DELETE', `/organizations/${org.id}/members/${admin.id}`, {
      token: owner.token,
    });
    expect((await accept(invited, api.lastToken(invited.email))).statusCode).toBe(404);

    await invite(invited.email);
    const late = await startApi();
    late.advance(7 * 86_400_000 + 1000);
    const response = await late.call('POST', '/invitations/accept', {
      token: invited.token,
      body: { token: api.lastToken(invited.email) },
    });
    expect(response.statusCode).toBe(404);
    await late.app.close();
  });
});

describe('projects and keys', () => {
  beforeAll(fresh);

  it('creates three environments and keeps names usable after deletion', async () => {
    const first = await api.createProject(org.id, owner, 'Café & Co.');
    expect(first.slug).toBe('cafe-co');
    expect(first.environments.map((e) => e.type)).toEqual(['DEVELOPMENT', 'STAGING', 'PRODUCTION']);
    const second = await api.createProject(org.id, owner, 'Café & Co.');
    expect(second.slug).toMatch(/^cafe-co-[0-9a-f]{6}$/);
    const as = { token: owner.token, org: org.id };
    await api.must(204, 'DELETE', `/projects/${first.id}`, as);
    await api.must(404, 'GET', `/projects/${first.id}`, as);
    expect((await api.createProject(org.id, owner, 'Café & Co.')).slug).toBe('cafe-co');
  });

  it('shows a key once, stores only its hash, and protects production', async () => {
    const project = await api.createProject(org.id, owner);
    const id = (type: string) => project.environments.find((e) => e.type === type)?.id ?? '';
    const developer = await api.addMember(org.id, owner, 'DEVELOPER');
    const as = { token: developer.token, org: org.id };
    const path = `/environments/${id('STAGING')}/api-keys`;
    const { key, id: keyId } = await api.must<{ key: string; id: string }>(201, 'POST', path, {
      ...as,
      body: { name: 'ci' },
    });
    expect(key).toMatch(/^snt_stg_[0-9A-Za-z]{8}_[0-9A-Za-z]{43}$/);
    const list = await api.call('GET', path, as);
    expect(list.body).not.toContain(key.split('_')[3]);
    const stored = await db.aPIKey.findUniqueOrThrow({ where: { id: keyId } });
    expect(stored.secretHash).toHaveLength(32);
    expect(JSON.stringify({ ...stored, secretHash: '' })).not.toContain(key.split('_')[3]);

    await api.must(403, 'POST', `/environments/${id('PRODUCTION')}/api-keys`, {
      ...as,
      body: { name: 'live' },
    });
    await api.must(204, 'DELETE', `/api-keys/${keyId}`, as);
    await api.must(404, 'DELETE', `/api-keys/${keyId}`, as);
  });

  it('refuses attempts to choose the owner or the tenant in the body', async () => {
    const as = { token: owner.token, org: org.id };
    await api.must(400, 'POST', '/projects', {
      ...as,
      body: { name: 'Shop', organizationId: randomUUID() },
    });
  });

  it('pages through everything exactly once', async () => {
    const own = await api.createOrganization(owner);
    for (let i = 0; i < 5; i += 1) await api.createProject(own.id, owner, `Project ${i}`);
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: { data: { name: string }[]; page: { nextCursor: string | null } } =
        await api.must(200, 'GET', `/projects?limit=2${cursor && `&cursor=${cursor}`}`, {
          token: owner.token,
          org: own.id,
        });
      seen.push(...page.data.map((p) => p.name));
      cursor = page.page.nextCursor;
    }
    expect(seen).toEqual(['Project 4', 'Project 3', 'Project 2', 'Project 1', 'Project 0']);
    const bad = await api.call('GET', '/projects?cursor=zzz', { token: owner.token, org: own.id });
    expect(bad.json()).toMatchObject({ code: 'INVALID_CURSOR' });
  });
});

describe('audit log', () => {
  it('records who did what, without secrets or full addresses', async () => {
    await fresh();
    const project = await api.createProject(org.id, owner);
    const environment = project.environments[0]?.id ?? '';
    const { key } = await api.must<{ key: string }>(
      201,
      'POST',
      `/environments/${environment}/api-keys`,
      { token: owner.token, org: org.id, body: { name: 'ci' }, ip: '203.0.113.77' },
    );
    const response = await api.call('GET', `/organizations/${org.id}/audit-logs`, {
      token: owner.token,
    });
    const { data } = response.json<{ data: { action: string; ipMasked: string }[] }>();
    expect(data.map((e) => e.action)).toEqual([
      'api_key.created',
      'project.created',
      'organization.created',
    ]);
    expect(data[0]?.ipMasked).toBe('203.0.113.0/24');
    expect(response.body).not.toContain(key.split('_')[3]);
  });
});
