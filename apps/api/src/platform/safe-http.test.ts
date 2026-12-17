import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSafeHttpClient, isPublicAddress } from './safe-http.js';

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001:db8::1',
    'nonsense',
  ])('refuses %s', (address) => expect(isPublicAddress(address)).toBe(false));

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111'])('allows %s', (address) =>
    expect(isPublicAddress(address)).toBe(true),
  );
});

describe('public targets only', () => {
  const answer = (...addresses: string[]) =>
    createSafeHttpClient({
      allowPrivateTargets: false,
      resolve: () =>
        Promise.resolve(
          addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
        ),
    });

  it.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://0177.0.0.1/',
    'http://[::1]/',
    'http://[::ffff:169.254.169.254]/',
    'https://169.254.169.254/latest/meta-data',
  ])('refuses the address %s in any notation', async (url) => {
    await expect(answer('8.8.8.8').get(url)).rejects.toMatchObject({ reason: 'blocked_address' });
  });

  it('refuses a name when any of its addresses is private', async () => {
    const mixed = answer('8.8.8.8', '10.0.0.1');
    await expect(mixed.get('https://example.com')).rejects.toMatchObject({
      reason: 'blocked_address',
    });
    await expect(mixed.assertAllowed('https://example.com')).rejects.toThrow();
  });

  it.each([
    'ftp://example.com',
    'file:///etc/passwd',
    'https://user:pw@example.com',
    'http://example.com:6379',
    'not a url',
  ])('refuses %s', async (url) => {
    await expect(answer('8.8.8.8').get(url)).rejects.toMatchObject({ reason: 'invalid_url' });
  });
});

describe('requests', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });
  async function serve(handler: RequestListener) {
    const started = createServer(handler);
    server = started;
    await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
    return (started.address() as AddressInfo).port;
  }

  it('asks DNS once and connects to exactly the address it checked', async () => {
    let host = '';
    const port = await serve((request, response) => {
      host = request.headers.host ?? '';
      response.end('ok');
    });
    // A second answer would send a naive client to another machine (DNS rebinding).
    const resolve = vi
      .fn<() => Promise<{ address: string; family: number }[]>>()
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])
      .mockResolvedValue([{ address: '10.255.255.1', family: 4 }]);
    const http = createSafeHttpClient({ allowPrivateTargets: true, resolve });
    expect(await http.get(`http://api.example.com:${port}/x`)).toMatchObject({
      status: 200,
      body: 'ok',
    });
    expect(host).toBe(`api.example.com:${port}`);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('reports a redirect and does not follow it', async () => {
    let requests = 0;
    const port = await serve((_request, response) => {
      requests += 1;
      response.writeHead(302, { location: 'http://169.254.169.254/' }).end();
    });
    const http = createSafeHttpClient({ allowPrivateTargets: true });
    expect((await http.get(`http://127.0.0.1:${port}`)).status).toBe(302);
    expect(requests).toBe(1);
  });

  it('gives up on slow servers, also when the body never ends', async () => {
    const http = createSafeHttpClient({ allowPrivateTargets: true, timeoutMs: 200 });
    const silent = await serve(() => undefined);
    await expect(http.get(`http://127.0.0.1:${silent}`)).rejects.toMatchObject({
      reason: 'timeout',
    });
    server?.close();
    const dripping = await serve((_request, response) => void response.write('x'));
    await expect(http.get(`http://127.0.0.1:${dripping}`)).rejects.toMatchObject({
      reason: 'timeout',
    });
  });

  it('reads at most 64 KB', async () => {
    const port = await serve((_request, response) => {
      const more = () => {
        while (response.write('x'.repeat(16_384)));
        response.once('drain', more);
      };
      more();
    });
    const http = createSafeHttpClient({ allowPrivateTargets: true });
    expect((await http.get(`http://127.0.0.1:${port}`)).body).toHaveLength(65_536);
  });

  it('names connection problems', async () => {
    const http = createSafeHttpClient({ allowPrivateTargets: true });
    await expect(http.get('http://127.0.0.1:1')).rejects.toMatchObject({ reason: 'connection' });
    await expect(http.get('http://does-not-exist.invalid')).rejects.toMatchObject({
      reason: 'dns',
    });
  });
});
