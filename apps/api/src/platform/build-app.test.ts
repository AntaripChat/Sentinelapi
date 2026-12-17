import { problemSchema } from '@sentinelapi/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp, type App, type AppOptions } from './build-app.js';
import { AppError } from './errors.js';

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const access = { config: { access: 'public' as const } };

async function setup(options: Partial<AppOptions> = {}, configOverrides = {}) {
  const logs: string[] = [];
  const built = await buildApp({
    mode: 'api',
    checks: {},
    logStream: { write: (line) => void logs.push(line) },
    ...options,
    config: { APP_ENV: 'test', LOG_LEVEL: 'info', TRUSTED_PROXY_HOPS: 0, ...configOverrides },
  });
  app = built;
  built.get('/boom', access, () => {
    throw new Error('password=hunter2 at /srv/app.ts');
  });
  built.get('/conflict', access, () => {
    throw new AppError(409, 'CONFLICT', 'That name is taken');
  });
  built.get('/ip', access, (request) => ({ ip: request.ip }));
  built.post(
    '/things',
    { ...access, schema: { body: z.strictObject({ name: z.string().max(5) }) } },
    () => ({ ok: true }),
  );
  return { app: built, logs };
}

describe('errors', () => {
  it('uses the same shape for every kind of failure', async () => {
    const { app } = await setup();
    const responses = await Promise.all([
      app.inject('/missing'),
      app.inject('/boom'),
      app.inject('/conflict'),
      app.inject({ method: 'POST', url: '/things', payload: { name: 'too long' } }),
      app.inject({ method: 'POST', url: '/things', payload: { name: 'a', role: 'OWNER' } }),
      app.inject({
        method: 'POST',
        url: '/things',
        headers: { 'content-type': 'application/json' },
        payload: '{bad',
      }),
      app.inject({ method: 'POST', url: '/things', payload: { name: 'x'.repeat(70_000) } }),
    ]);
    expect(responses.map((r) => [r.statusCode, problemSchema.parse(r.json()).code])).toEqual([
      [404, 'NOT_FOUND'],
      [500, 'INTERNAL_ERROR'],
      [409, 'CONFLICT'],
      [400, 'VALIDATION_FAILED'],
      [400, 'VALIDATION_FAILED'],
      [400, 'BAD_REQUEST'],
      [413, 'PAYLOAD_TOO_LARGE'],
    ]);
    for (const response of responses) {
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.json<{ requestId: string }>().requestId).toBe(
        response.headers['x-request-id'],
      );
    }
    expect(responses[3]?.json<{ errors: unknown }>().errors).toMatchObject([{ path: 'name' }]);
  });

  it('hides internal details from the caller but logs them', async () => {
    const { app, logs } = await setup();
    const response = await app.inject('/boom');
    expect(response.body).not.toMatch(/hunter2|srv/);
    expect(logs.join('')).toContain('hunter2');
  });
});

describe('request IDs', () => {
  it('keeps a safe one and replaces an unsafe one', async () => {
    const { app } = await setup();
    const id = async (value: string) =>
      (await app.inject({ url: '/ip', headers: { 'x-request-id': value } })).headers[
        'x-request-id'
      ];
    expect(await id('abc-123')).toBe('abc-123');
    expect(await id('evil"injection')).toMatch(/^req_/);
    expect(await id('x'.repeat(65))).toMatch(/^req_/);
  });
});

describe('logging', () => {
  it('never contains tokens, cookies, query strings or raw paths', async () => {
    const { app, logs } = await setup();
    await app.inject({
      url: '/ip?token=planted-query',
      headers: { authorization: 'Bearer planted-auth', cookie: 'sid=planted-cookie' },
    });
    await app.inject('/reset/planted-path');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('')).not.toContain('planted');
  });
});

describe('proxy trust', () => {
  const headers = { 'x-forwarded-for': '9.9.9.9, 203.0.113.7' };

  it('ignores forwarded addresses by default', async () => {
    const { app } = await setup();
    expect((await app.inject({ url: '/ip', headers })).json()).toEqual({ ip: '127.0.0.1' });
  });

  it('believes only the address added by our own proxy', async () => {
    const { app } = await setup({}, { TRUSTED_PROXY_HOPS: 1 });
    expect((await app.inject({ url: '/ip', headers })).json()).toEqual({ ip: '203.0.113.7' });
  });
});

describe('start-up and headers', () => {
  it('refuses a route that does not say who may call it', async () => {
    const { app } = await setup();
    expect(() => app.get('/forgotten', () => 'x')).toThrow(/does not declare config.access/);
  });

  it('sends secure headers', async () => {
    const { app } = await setup();
    const { headers } = await app.inject('/ip');
    expect(headers).toMatchObject({
      'content-security-policy': "default-src 'none';frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
    });
    expect(headers).toHaveProperty('strict-transport-security');
    expect(headers).not.toHaveProperty('x-powered-by');
  });

  it('publishes the API description everywhere except production', async () => {
    const { app: open } = await setup();
    expect((await open.inject('/api/v1/openapi.json')).json()).toMatchObject({ openapi: '3.1.0' });
    await open.close();
    const { app: production } = await setup({}, { APP_ENV: 'production' });
    expect((await production.inject('/api/v1/openapi.json')).statusCode).toBe(404);
  });
});

describe('health', () => {
  it('reports ready only when every dependency answers', async () => {
    const { app } = await setup({
      checks: { postgres: async () => 1, redisQueue: () => Promise.reject(new Error('down')) },
    });
    const ready = await app.inject('/health/ready');
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({
      status: 'unavailable',
      checks: { postgres: 'ok', redisQueue: 'failed' },
    });
    expect((await app.inject('/health/live')).statusCode).toBe(200);
  });
});
