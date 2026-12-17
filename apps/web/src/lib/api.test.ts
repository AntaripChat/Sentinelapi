import { beforeEach, describe, expect, it, vi } from 'vitest';
import { organizationListSchema } from '@sentinelapi/shared';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const problem = (status: number, code: string) =>
  json(status, { type: 't', title: 'Refused', status, code, requestId: 'req_1' });

/** A fresh copy of the module per test, because the token lives inside it. */
async function load(handler: (path: string, init: RequestInit) => Response) {
  vi.resetModules();
  const calls: { path: string; auth: string | null }[] = [];
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    calls.push({ path, auth: new Headers(init.headers).get('authorization') });
    return Promise.resolve(handler(path, init));
  });
  const locks = { request: (_name: string, work: () => Promise<void>) => work() };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  return { ...(await import('./api')), calls };
}

beforeEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('gets a new token when the old one expired, then repeats the request', async () => {
    const { api, session, calls } = await load((path, init) => {
      if (path.endsWith('/refresh')) return json(200, { accessToken: 'new', expiresIn: 600 });
      const auth = new Headers(init.headers).get('authorization');
      return auth === 'Bearer new' ? json(200, { data: [] }) : problem(401, 'UNAUTHENTICATED');
    });
    session.start('old');
    const requests = [1, 2].map(() =>
      api('GET', '/organizations', { schema: organizationListSchema }),
    );
    await expect(Promise.all(requests)).resolves.toEqual([{ data: [] }, { data: [] }]);
    expect(calls.filter((c) => c.path.endsWith('/refresh'))).toHaveLength(1);
  });

  it('signs out when the session has ended, but not when the server is down', async () => {
    let status = 503;
    const { refreshSession, session } = await load(() =>
      problem(status, status === 503 ? 'OVERLOADED' : 'UNAUTHENTICATED'),
    );
    await expect(refreshSession()).rejects.toMatchObject({ status: 503 });
    expect(session.get()).toBe('unknown');
    status = 401;
    await refreshSession();
    expect(session.get()).toBe('signedOut');
  });

  it('never writes the token to browser storage', async () => {
    const { session } = await load(() => json(200, {}));
    session.start('secret-token');
    expect(JSON.stringify([localStorage, sessionStorage].map(Object.entries))).not.toContain(
      'secret-token',
    );
    expect(document.cookie).not.toContain('secret-token');
  });
});
