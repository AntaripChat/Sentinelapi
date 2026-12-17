import { randomUUID } from 'node:crypto';
import { PrismaClient, createClient } from '@sentinelapi/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { APP_URL, freshIp, PASSWORD, refreshCookie, startApi, type Api } from './harness.js';

let api: Api;
let db: PrismaClient;
beforeAll(async () => {
  api = await startApi();
  db = createClient({ url: inject('services').databaseSystem, maxConnections: 1 });
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
});

const newEmail = () => `${randomUUID()}@example.com`;
const register = (email: string, password = PASSWORD) =>
  api.call('POST', '/auth/register', { body: { name: 'Ada', email, password } });
const login = (email: string, password = PASSWORD, ip?: string) =>
  api.call('POST', '/auth/login', { body: { email, password }, ...(ip && { ip }) });
const refresh = (cookie: string, origin = APP_URL) =>
  api.call('POST', '/auth/refresh', { cookie, origin });

describe('sign-up', () => {
  it('stores Argon2id, and signs in only after the email is confirmed', async () => {
    const email = newEmail();
    expect((await register(email)).statusCode).toBe(202);
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect((await login(email)).json()).toMatchObject({ status: 403, code: 'EMAIL_NOT_VERIFIED' });

    const token = api.lastToken(email);
    const verify = (password: string) =>
      api.call('POST', '/auth/verify-email', { body: { token, password } });
    expect((await verify('not-the-password')).statusCode).toBe(401);
    expect((await verify(PASSWORD)).statusCode).toBe(200);
    expect((await verify(PASSWORD)).statusCode).toBe(400);
    expect((await login(email.toUpperCase())).statusCode).toBe(200);
  });

  it('does not reveal that an email is taken, and cannot replace its password', async () => {
    const account = await api.createAccount();
    const known = await register(account.email, 'another-password-99');
    const unknown = await register(newEmail());
    expect([known.statusCode, known.body]).toEqual([unknown.statusCode, unknown.body]);
    expect(api.inbox.at(-2)?.subject).toBe('You already have an account');
    expect((await login(account.email, 'another-password-99')).statusCode).toBe(401);
    expect((await login(account.email)).statusCode).toBe(200);
  });

  it('keeps the first password of an unconfirmed account', async () => {
    const email = newEmail();
    await register(email);
    await register(email, 'attacker-password-1');
    const body = { token: api.lastToken(email), password: 'attacker-password-1' };
    expect((await api.call('POST', '/auth/verify-email', { body })).statusCode).toBe(401);
  });

  it.each([
    ['short', 'only-11-chr'],
    ['common', 'password1234'],
    ['repetitive', 'aaaaaaaaaaaaaa'],
    ['containing the product name', 'sentinelapi-2026'],
  ])('refuses a password that is %s', async (_why, password) => {
    expect((await register(newEmail(), password)).statusCode).toBe(400);
  });

  it('refuses fields it does not know', async () => {
    const response = await api.call('POST', '/auth/register', {
      body: { name: 'A', email: newEmail(), password: PASSWORD, platformRole: 'SUPER_ADMIN' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('stops accepting a confirmation link after 24 hours', async () => {
    const late = await startApi();
    const email = newEmail();
    await late.must(202, 'POST', '/auth/register', {
      body: { name: 'A', email, password: PASSWORD },
    });
    late.advance(24 * 3_600_000 + 1000);
    await late.must(400, 'POST', '/auth/verify-email', {
      body: { token: late.lastToken(email), password: PASSWORD },
    });
    await late.app.close();
  });
});

describe('login', () => {
  it('answers the same for a wrong password and an unknown email', async () => {
    const account = await api.createAccount();
    const wrong = (await login(account.email, 'wrong-password-1')).json<object>();
    const unknown = (await login(newEmail(), 'wrong-password-1')).json<object>();
    expect({ ...wrong, requestId: '' }).toEqual({ ...unknown, requestId: '' });
  });

  it('delays an attacker without locking out the owner on another network', async () => {
    const account = await api.createAccount();
    const attacker = freshIp();
    for (let i = 0; i < 5; i += 1) {
      expect((await login(account.email, `guess-number-${i}`, attacker)).statusCode).toBe(401);
    }
    const blocked = await login(account.email, PASSWORD, attacker);
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await login(account.email)).statusCode).toBe(200);
  });

  it('limits one address trying many accounts, counted across server processes', async () => {
    const second = await startApi();
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      const server = i % 2 ? api : second;
      const response = await server.call('POST', '/auth/login', {
        ip,
        body: { email: newEmail(), password: 'wrong-password-1' },
      });
      statuses.push(response.statusCode);
    }
    await second.app.close();
    expect(statuses.slice(0, 20).every((status) => status === 401)).toBe(true);
    expect(statuses[20]).toBe(429);
  });

  it('sets a cookie that scripts cannot read and other sites cannot send', async () => {
    const account = await api.createAccount();
    const cookie = (await login(account.email)).cookies[0];
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api/v1/auth' });
  });

  it('records failures in the audit log without the password', async () => {
    const account = await api.createAccount();
    await login(account.email, 'super-wrong-secret');
    const [event] = await db.auditLog.findMany({
      where: { actorUserId: account.id, action: 'auth.login_failed' },
    });
    expect(event).toBeDefined();
    expect(JSON.stringify(event)).not.toContain('super-wrong-secret');
  });
});

describe('access tokens', () => {
  const me = (token: string) => api.call('GET', '/me', { token });

  it('refuses missing, altered, unsigned and foreign tokens', async () => {
    const { token } = await api.createAccount();
    const [header = '', payload = '', signature = ''] = token.split('.');
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as object;
    const forged = [
      '',
      'nonsense',
      `${header}.${encode({ ...claims, sub: randomUUID() })}.${signature}`,
      `${encode({ alg: 'none' })}.${payload}.`,
    ];
    for (const candidate of forged) expect((await me(candidate)).statusCode).toBe(401);
    expect((await me(token)).statusCode).toBe(200);
    expect(Object.keys(claims).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'sid', 'sub']);
  });

  it('stops working the moment its session is revoked', async () => {
    const account = await api.createAccount();
    const second = (await login(account.email)).json<{ accessToken: string }>().accessToken;
    const { data } = await api.must<{ data: { id: string; current: boolean }[] }>(
      200,
      'GET',
      '/me/sessions',
      { token: account.token },
    );
    expect(data).toHaveLength(2);
    const other = data.find((session) => !session.current);
    await api.must(204, 'DELETE', `/me/sessions/${other?.id}`, { token: account.token });
    expect((await me(second)).statusCode).toBe(401);
    expect((await me(account.token)).statusCode).toBe(200);
  });

  it('cannot revoke another person’s session', async () => {
    const [a, b] = [await api.createAccount(), await api.createAccount()];
    const { data } = await api.must<{ data: { id: string }[] }>(200, 'GET', '/me/sessions', {
      token: b.token,
    });
    await api.must(404, 'DELETE', `/me/sessions/${data[0]?.id}`, { token: a.token });
    expect((await me(b.token)).statusCode).toBe(200);
  });
});

describe('refresh', () => {
  it('replaces the token each time', async () => {
    const account = await api.createAccount();
    const first = await refresh(account.cookie);
    expect(first.statusCode).toBe(200);
    expect(refreshCookie(first)).not.toBe(account.cookie);
    expect((await refresh(refreshCookie(first))).statusCode).toBe(200);
  });

  it('lets two tabs refresh at the same moment', async () => {
    const account = await api.createAccount();
    const results = await Promise.all([refresh(account.cookie), refresh(account.cookie)]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    const cookies = results.map(refreshCookie).filter(Boolean);
    expect(cookies).toHaveLength(1);
    expect((await refresh(cookies[0] ?? '')).statusCode).toBe(200);
  });

  it('ends the session when a replaced token comes back later', async () => {
    const own = await startApi();
    const account = await own.createAccount();
    const call = (cookie: string) => own.call('POST', '/auth/refresh', { cookie, origin: APP_URL });
    const newest = refreshCookie(await call(account.cookie));
    own.advance(11_000);
    expect((await call(account.cookie)).statusCode).toBe(401);
    expect((await call(newest)).statusCode).toBe(401);
    expect((await own.call('GET', '/me', { token: account.token })).statusCode).toBe(401);
    await own.app.close();
    expect(
      await db.auditLog.count({
        where: { actorUserId: account.id, action: 'session.token_reuse_detected' },
      }),
    ).toBe(1);
  });

  it('refuses requests from another site', async () => {
    const { cookie } = await api.createAccount();
    expect((await refresh(cookie, 'https://evil.example')).statusCode).toBe(403);
    expect((await api.call('POST', '/auth/refresh', { cookie })).statusCode).toBe(403);
    expect((await refresh(cookie)).statusCode).toBe(200);
  });

  it('logs out for real', async () => {
    const account = await api.createAccount();
    await api.must(204, 'POST', '/auth/logout', { cookie: account.cookie, origin: APP_URL });
    expect((await refresh(account.cookie)).statusCode).toBe(401);
    expect((await api.call('GET', '/me', { token: account.token })).statusCode).toBe(401);
  });
});

describe('passwords', () => {
  it('resets once, signs out every device and cancels older links', async () => {
    const account = await api.createAccount();
    const ask = () =>
      api.must(202, 'POST', '/auth/forgot-password', { body: { email: account.email } });
    await ask();
    const older = api.lastToken(account.email);
    await ask();
    const newest = api.lastToken(account.email);
    const reset = (token: string) =>
      api.call('POST', '/auth/reset-password', { body: { token, password: 'brand-new-secret-7' } });
    expect((await reset(older)).statusCode).toBe(400);
    expect((await reset(newest)).statusCode).toBe(204);
    expect((await reset(newest)).statusCode).toBe(400);
    expect((await refresh(account.cookie)).statusCode).toBe(401);
    expect((await login(account.email)).statusCode).toBe(401);
    expect((await login(account.email, 'brand-new-secret-7')).statusCode).toBe(200);
  });

  it('does not reveal unknown addresses', async () => {
    const before = api.inbox.length;
    const response = await api.call('POST', '/auth/forgot-password', {
      body: { email: newEmail() },
    });
    expect(response.statusCode).toBe(202);
    expect(api.inbox).toHaveLength(before);
  });

  it('changes with the current password and signs out other devices', async () => {
    const account = await api.createAccount();
    const other = (await login(account.email)).json<{ accessToken: string }>().accessToken;
    const change = (currentPassword: string) =>
      api.call('POST', '/me/change-password', {
        token: account.token,
        body: { currentPassword, newPassword: 'brand-new-secret-8' },
      });
    expect((await change('wrong-password-1')).statusCode).toBe(403);
    expect((await change(PASSWORD)).statusCode).toBe(204);
    expect((await api.call('GET', '/me', { token: other })).statusCode).toBe(401);
    expect((await api.call('GET', '/me', { token: account.token })).statusCode).toBe(200);
  });
});

describe('account deletion', () => {
  it('is blocked for owners, then removes personal data', async () => {
    const account = await api.createAccount('Grace Hopper');
    const org = await api.createOrganization(account);
    const remove = () =>
      api.call('DELETE', '/me', { token: account.token, body: { password: PASSWORD } });
    expect((await remove()).statusCode).toBe(409);
    await api.must(204, 'DELETE', `/organizations/${org.id}`, {
      token: account.token,
      body: { confirmName: org.name },
    });
    expect((await remove()).statusCode).toBe(204);
    expect((await api.call('GET', '/me', { token: account.token })).statusCode).toBe(401);
    expect((await login(account.email)).statusCode).toBe(401);
    const row = await db.user.findUniqueOrThrow({ where: { id: account.id } });
    expect(JSON.stringify(row)).not.toMatch(/Grace|example\.com/);
  });
});
