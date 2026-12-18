import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { ingestBatchSchema, ingestedEventSchema } from '@sentinelapi/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SentinelAPI, type SentinelEvent, type SentinelOptions } from '../src/index.js';
import { VERSION } from '../src/version.js';

interface Received {
  raw: string;
  headers: Record<string, string | string[] | undefined>;
  body: { batchId: string; droppedCount: number; events: SentinelEvent[] };
}

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
  vi.restoreAllMocks();
});

/** A stand-in for the SentinelAPI server that records the exact bytes it gets. */
async function startCollector(respond: (n: number) => number = () => 202) {
  const received: Received[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = gunzipSync(Buffer.concat(chunks)).toString();
      received.push({ raw, headers: request.headers, body: JSON.parse(raw) as Received['body'] });
      response.writeHead(respond(received.length)).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const events = () => received.flatMap((item) => item.body.events);
  return { received, events, endpoint };
}

async function startApp(
  endpoint: string,
  options: Partial<SentinelOptions> = {},
): Promise<FastifyInstance> {
  const app = Fastify();
  cleanup.push(() => app.close());
  await app.register(
    SentinelAPI({
      apiKey: 'snt_dev_test',
      endpoint,
      environment: 'development',
      flushIntervalMs: 100,
      onError: () => undefined,
      ...options,
    }),
  );
  app.get('/users/:id', () => ({ ok: true }));
  app.post('/login', (_request, reply) => reply.code(401).send({ error: 'no' }));
  app.get('/boom', () => {
    throw new Error('secret-in-error-message');
  });
  app.get('/slow', () => new Promise((resolve) => setTimeout(() => resolve('late'), 300)));
  await app.ready();
  return app;
}

describe('collection', () => {
  it('reports pattern, status and category, in the form the server accepts', async () => {
    const collector = await startCollector();
    const app = await startApp(collector.endpoint);
    await app.inject('/users/42');
    await app.inject({ method: 'POST', url: '/login' });
    await app.inject('/boom');
    await app.inject('/no/such/page');
    await vi.waitFor(() => expect(collector.events()).toHaveLength(4));
    expect(collector.events().map((e) => [e.method, e.route, e.status, e.errorCategory])).toEqual([
      ['GET', '/users/:id', 200, 'NONE'],
      ['POST', '/login', 401, 'AUTHENTICATION'],
      ['GET', '/boom', 500, 'SERVER'],
      ['GET', '__unmatched__', 404, 'NOT_FOUND'],
    ]);
    // The same schemas that the ingestion endpoint uses.
    for (const { body } of collector.received) ingestBatchSchema.parse(body);
    for (const event of collector.events()) ingestedEventSchema.parse(event);
  });

  it('covers routes in other plugins, and skips ignored ones', async () => {
    const collector = await startCollector();
    const app = Fastify();
    cleanup.push(() => app.close());
    await app.register(
      SentinelAPI({
        apiKey: 'k',
        endpoint: collector.endpoint,
        environment: 'staging',
        flushIntervalMs: 100,
        ignoreRoutes: ['/v1/health'],
      }),
    );
    await app.register(
      (child, _options, done) => {
        child.get('/items', () => []);
        child.get('/health', () => 'ok');
        done();
      },
      { prefix: '/v1' },
    );
    await app.inject('/v1/health');
    await app.inject('/v1/items');
    await vi.waitFor(() => expect(collector.events()).toHaveLength(1));
    expect(collector.events()[0]?.route).toBe('/v1/items');
  });

  it('reports a caller who went away, once', async () => {
    const collector = await startCollector();
    const app = await startApp(collector.endpoint);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const request = httpRequest({ port, host: '127.0.0.1', path: '/slow' });
    request.on('error', () => undefined);
    request.end();
    await new Promise((resolve) => setTimeout(resolve, 100));
    request.destroy();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(collector.events().map((e) => [e.route, e.status, e.errorCategory])).toEqual([
      ['/slow', 499, 'ABORTED'],
    ]);
  });

  it('lets beforeSend change and drop events', async () => {
    const collector = await startCollector();
    const app = await startApp(collector.endpoint, {
      beforeSend: (event) => (event.status === 401 ? null : { ...event, route: '/renamed' }),
    });
    await app.inject({ method: 'POST', url: '/login' });
    await app.inject('/users/1');
    await vi.waitFor(() => expect(collector.events()).toHaveLength(1));
    expect(collector.events()[0]?.route).toBe('/renamed');
  });
});

describe('secrets', () => {
  it('never leave the app, wherever a caller puts them', async () => {
    const collector = await startCollector();
    const app = await startApp(collector.endpoint);
    const secrets = {
      path: 'planted-path',
      query: 'planted-query',
      header: 'planted-header',
      auth: 'planted-auth',
      cookie: 'planted-cookie',
      body: 'planted-body',
      requestId: 'planted id with spaces',
      unknown: 'planted-unknown',
    };
    await app.inject({
      method: 'POST',
      url: `/login?token=${secrets.query}`,
      headers: {
        authorization: `Bearer ${secrets.auth}`,
        cookie: `sid=${secrets.cookie}`,
        'x-api-key': secrets.header,
        'request-id': secrets.requestId,
        'user-agent': secrets.header,
      },
      payload: { password: secrets.body },
    });
    await app.inject(`/users/${secrets.path}`);
    await app.inject(`/reset/${secrets.unknown}`);
    await app.inject('/boom');
    await vi.waitFor(() => expect(collector.events()).toHaveLength(4));
    const bytes = collector.received.map((item) => item.raw).join('');
    for (const secret of [...Object.values(secrets), 'planted', 'secret-in-error-message']) {
      expect(bytes).not.toContain(secret);
    }
  });
});

describe('failures stay inside the SDK', () => {
  it('retries the same batch under the same ID, so nothing is counted twice', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const collector = await startCollector((n) => (n === 1 ? 503 : 202));
    const app = await startApp(collector.endpoint);
    await app.inject('/users/1');
    await vi.waitFor(() => expect(collector.received).toHaveLength(2), { timeout: 3000 });
    const [first, second] = collector.received;
    expect(second?.body.batchId).toBe(first?.body.batchId);
    expect(second?.body.events).toEqual(first?.body.events);
  });

  it('keeps answering normally, with bounded memory, while the server is gone', async () => {
    const errors: string[] = [];
    const app = await startApp('http://127.0.0.1:1', {
      maxBufferSize: 100,
      maxBatchSize: 10,
      onError: (error) => errors.push(error.message),
    });
    for (let i = 0; i < 500; i += 1) {
      expect((await app.inject(`/users/${i}`)).statusCode).toBe(200);
    }
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
    // Growing pauses: not one attempt per request.
    expect(errors.length).toBeLessThan(5);
    const started = Date.now();
    await app.close();
    expect(Date.now() - started).toBeLessThan(2500);
  });

  it('says how many events were dropped once the server is back', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const collector = await startCollector((n) => (n === 1 ? 503 : 202));
    const app = await startApp(collector.endpoint, { maxBufferSize: 50, maxBatchSize: 20 });
    for (let i = 0; i < 200; i += 1) await app.inject('/users/1');
    await vi.waitFor(
      () => {
        const accepted = collector.received.slice(1).flatMap((item) => item.body.events).length;
        const dropped = collector.received
          .slice(1)
          .reduce((sum, item) => sum + item.body.droppedCount, 0);
        expect(dropped).toBeGreaterThan(0);
        expect(accepted + dropped).toBe(200);
      },
      { timeout: 4000 },
    );
  });

  it('stops asking for a while after the key was refused', async () => {
    const errors: string[] = [];
    const collector = await startCollector(() => 401);
    const app = await startApp(collector.endpoint, { onError: (e) => errors.push(e.message) });
    await app.inject('/users/1');
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    await app.inject('/users/1');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(collector.received).toHaveLength(1);
  });

  it.each([
    ['no key', { apiKey: undefined }],
    ['a bad address', { endpoint: 'nope' }],
    ['a wrong environment', { environment: 'prod' as 'production' }],
  ])('switches itself off with %s', async (_name, options) => {
    const errors: string[] = [];
    const app = await startApp('http://127.0.0.1:1', {
      ...options,
      onError: (error) => errors.push(error.message),
    });
    expect((await app.inject('/users/1')).statusCode).toBe(200);
    expect(errors).toEqual([expect.stringMatching(/^monitoring is off/)]);
  });

  it('survives callbacks that throw', async () => {
    const broken = () => {
      throw new Error('broken callback');
    };
    const app = await startApp('http://127.0.0.1:1', { beforeSend: broken, onError: broken });
    expect((await app.inject('/users/1')).statusCode).toBe(200);
  });

  it('sends what is left when the app closes', async () => {
    const collector = await startCollector();
    const app = await startApp(collector.endpoint, { flushIntervalMs: 60_000 });
    for (let i = 0; i < 7; i += 1) await app.inject('/users/1');
    await app.close();
    expect(collector.events()).toHaveLength(7);
  });
});

it('reports the version of its package', () => {
  const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  expect((JSON.parse(manifest) as { version: string }).version).toBe(VERSION);
});

describe('configuration report', () => {
  async function postureOf(build: (app: FastifyInstance) => void | Promise<void>) {
    const reports: unknown[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        if (request.url?.endsWith('/posture'))
          reports.push(JSON.parse(Buffer.concat(chunks).toString()));
        response.writeHead(202).end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    const app = Fastify();
    cleanup.push(() => app.close());
    await app.register(SentinelAPI({ apiKey: 'k', endpoint, environment: 'production' }));
    await build(app);
    await app.ready();
    await app.inject({ url: '/debug/config' });
    await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { authorization: 'Bearer secret-token' },
      payload: { a: 1 },
    });
    await app.inject({
      url: '/login',
      headers: { origin: 'https://a.example', cookie: 'sid=secret-cookie' },
    });
    await app.inject({ url: '/login', headers: { origin: 'https://b.example' } });
    await app.inject({ url: '/login', headers: { origin: 'https://c.example' } });
    await vi.advanceTimersByTimeAsync(31_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    return reports[0] as { posture: Record<string, unknown> };
  }

  it('describes routes, headers, CORS and cookies, and nothing else', async () => {
    const { posture } = await postureOf((app) => {
      app.get('/debug/config', () => ({ ok: true }));
      app.post('/orders', () => ({ ok: true }));
      app.post('/validated', { schema: { body: { type: 'object' } } }, () => ({ ok: true }));
      app.get('/login', (request, reply) =>
        reply
          .header('x-powered-by', 'Express')
          .header('access-control-allow-origin', request.headers.origin ?? '')
          .header('access-control-allow-credentials', 'true')
          .header('set-cookie', 'session=planted-value; Path=/; SameSite=Lax')
          .send('ok'),
      );
    });
    expect(posture).toMatchObject({
      plugins: [],
      routes: expect.arrayContaining([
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
          method: 'POST',
          url: '/validated',
          hasBodySchema: true,
          hasQuerySchema: false,
          anonymousSuccess: false,
        },
      ]),
      responses: {
        sampled: 5,
        headerCounts: { 'x-powered-by': 3, 'access-control-allow-origin': 3 },
        cors: { wildcard: false, credentials: true, echoedOrigins: 3 },
        cookies: { total: 3, withoutSecure: 3, withoutHttpOnly: 3, withoutSameSite: 0 },
      },
    });
    const text = JSON.stringify(posture);
    for (const secret of ['planted', 'secret', 'session', 'Express', 'a.example']) {
      expect(text).not.toContain(secret);
    }
  });

  it('finds security plugins by name', async () => {
    const { posture } = await postureOf(async (app) => {
      await app.register(
        fp((_instance, _options, done) => done(), { name: '@fastify/rate-limit' }),
      );
    });
    expect(posture.plugins).toEqual(['@fastify/rate-limit']);
  });
});
