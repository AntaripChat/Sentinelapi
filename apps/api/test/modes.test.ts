import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { RedisContainer } from '@testcontainers/redis';
import { afterAll, describe, expect, inject, it, vi } from 'vitest';

const apiRoot = fileURLToPath(new URL('..', import.meta.url));
const shared = inject('services');
// A database of its own in Redis: the worker started here must not take jobs of other tests.
const services = { ...shared, redis: `${shared.redis}/5` };
const children: ChildProcess[] = [];

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
});

/** Starts a real process, exactly as a container would, and waits until it listens. */
async function start(entry: string, env: Record<string, string> = {}) {
  let output = '';
  const child = spawn(
    process.execPath,
    ['--conditions=source', '--import', 'tsx', `src/${entry}.ts`],
    {
      cwd: apiRoot,
      env: {
        PATH: process.env.PATH,
        APP_ENV: 'test',
        APP_URL: 'http://localhost',
        PORT: '0',
        DATABASE_URL_APP: services.databaseApp,
        DATABASE_URL_SYSTEM: services.databaseSystem,
        REDIS_QUEUE_URL: services.redis,
        REDIS_CACHE_URL: services.redis,
        JWT_SECRET: 'test-only-'.repeat(5),
        SMTP_URL: 'smtp://127.0.0.1:1',
        EMAIL_FROM: 'test@example.com',
        ...env,
      },
    },
  );
  children.push(child);
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const url = await vi.waitFor(
    () => {
      const address = /http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0];
      if (!address) throw new Error(`not listening yet:\n${output}`);
      return address;
    },
    { timeout: 20_000, interval: 100 },
  );
  return { child, url, output: () => output };
}

const ready = async (url: string) => (await fetch(`${url}/health/ready`)).json();

describe.each(['server-api', 'server-ingest', 'worker'])('%s', (entry) => {
  it('becomes ready and stops cleanly on SIGTERM', async () => {
    const { child, url, output } = await start(entry);
    await vi.waitFor(async () => expect(await ready(url)).toMatchObject({ status: 'ok' }), {
      timeout: 10_000,
    });
    child.kill('SIGTERM');
    const [exitCode] = (await once(child, 'exit')) as [number | null];
    expect(exitCode, output()).toBe(0);
  });
});

describe('worker', () => {
  it('creates event partitions as soon as it starts', async () => {
    const { child, output } = await start('worker');
    await vi.waitFor(() => expect(output()).toContain('ensure-event-partitions'), {
      timeout: 10_000,
    });
    child.kill('SIGTERM');
    await once(child, 'exit');
  });
});

describe('failures', () => {
  it('starts without Redis, reports it, and recovers by itself', async () => {
    const own = await new RedisContainer('redis:7-alpine')
      .withExposedPorts({ container: 6379, host: 56_399 })
      .start();
    try {
      const { url } = await start('server-ingest', {
        REDIS_QUEUE_URL: 'redis://127.0.0.1:56399',
      });
      await vi.waitFor(async () => expect(await ready(url)).toMatchObject({ status: 'ok' }), {
        timeout: 10_000,
      });
      await own.restart();
      await vi.waitFor(async () => expect(await ready(url)).toMatchObject({ status: 'ok' }), {
        timeout: 20_000,
        interval: 250,
      });
    } finally {
      await own.stop();
    }
    const { url } = await start('server-ingest', { REDIS_QUEUE_URL: 'redis://127.0.0.1:1' });
    await vi.waitFor(
      async () => {
        const response = await fetch(`${url}/health/ready`);
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({
          checks: { redisQueue: 'failed', redisCache: 'ok' },
        });
      },
      { timeout: 10_000 },
    );
  });

  it('refuses to start with a bad setting', async () => {
    await expect(start('server-api', { APP_URL: 'nope' })).rejects.toThrow(/APP_URL/);
  }, 30_000);
});
