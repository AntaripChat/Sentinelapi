import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, isIPv4 } from 'node:net';

const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 64 * 1024;

const blockedV4 = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, includes cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // former 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarks
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, includes broadcast
] as const) {
  blockedV4.addSubnet(network, bits, 'ipv4');
}

// For IPv6 the other way round: only the public range, minus the parts with a special meaning.
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
blockedV6.addSubnet('2001::', 23, 'ipv6'); // protocol assignments, includes Teredo
blockedV6.addSubnet('2001:db8::', 32, 'ipv6'); // documentation
blockedV6.addSubnet('2002::', 16, 'ipv6'); // 6to4 can carry a private IPv4 address
blockedV6.addSubnet('3fff::', 20, 'ipv6'); // documentation

/** True only for addresses on the public internet. Forms that wrap an IPv4 address are refused. */
export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !blockedV4.check(address, 'ipv4');
  return (
    isIP(address) === 6 && publicV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6')
  );
}

export type SafeHttpFailure =
  'invalid_url' | 'blocked_address' | 'dns' | 'timeout' | 'tls' | 'connection';

/** Says what went wrong without repeating details of the network. */
export class SafeHttpError extends Error {
  readonly reason: SafeHttpFailure;
  constructor(reason: SafeHttpFailure) {
    super(`request refused or failed: ${reason}`);
    this.name = 'SafeHttpError';
    this.reason = reason;
  }
}

export interface SafeHttpOptions {
  /** Local development only. The configuration refuses it in staging and production. */
  allowPrivateTargets: boolean;
  timeoutMs?: number;
  resolve?: (hostname: string) => Promise<{ address: string; family: number }[]>;
}

export interface SafeResponse {
  status: number;
  latencyMs: number;
  /** Lower-case names. Repeated headers are joined with ", ". */
  headers: Record<string, string>;
  /** At most 64 KB. */
  body: string;
}

export type SafeHttpClient = ReturnType<typeof createSafeHttpClient>;

/**
 * The only way for our servers to call an address that a customer typed in (docs/security/11,
 * section 11.4). It checks every address the name resolves to, then connects to exactly the
 * address it checked, so a second DNS answer cannot send it somewhere else.
 */
export function createSafeHttpClient(options: SafeHttpOptions) {
  const { allowPrivateTargets, timeoutMs = TIMEOUT_MS } = options;
  const resolve = options.resolve ?? ((hostname) => dnsLookup(hostname, { all: true }));

  /** Throws for anything that is not a plain public web address. */
  function parse(input: string): URL {
    if (!URL.canParse(input)) throw new SafeHttpError('invalid_url');
    const url = new URL(input);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    // URL leaves the port empty when it is the normal one for the protocol.
    if (!web || url.username || url.password || (url.port && !allowPrivateTargets)) {
      throw new SafeHttpError('invalid_url');
    }
    return url;
  }

  async function checkedAddress(url: URL): Promise<{ address: string; family: number }> {
    // The URL parser has already turned forms like "0x7f.1" into "127.0.0.1".
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(hostname);
    const addresses = family
      ? [{ address: hostname, family }]
      : await resolve(hostname).catch(() => {
          throw new SafeHttpError('dns');
        });
    const first = addresses[0];
    if (!first) throw new SafeHttpError('dns');
    if (!allowPrivateTargets && !addresses.every((entry) => isPublicAddress(entry.address))) {
      throw new SafeHttpError('blocked_address');
    }
    return first;
  }

  return {
    /** Checks an address without calling it, to give early feedback in a form. */
    assertAllowed: async (input: string): Promise<void> => {
      await checkedAddress(parse(input));
    },

    /**
     * A GET or OPTIONS request without credentials. Redirects are reported and never followed.
     * Extra headers are for the CORS check only.
     */
    async get(
      input: string,
      {
        method = 'GET',
        headers = {},
      }: { method?: 'GET' | 'OPTIONS'; headers?: Record<string, string> } = {},
    ): Promise<SafeResponse> {
      const url = parse(input);
      const signal = AbortSignal.timeout(timeoutMs);
      const target = await Promise.race([
        checkedAddress(url),
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new SafeHttpError('timeout')));
        }),
      ]);
      const startedAt = performance.now();
      try {
        const response = await new Promise<IncomingMessage>((resolvePromise, reject) => {
          const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
          send(
            url,
            {
              method,
              signal,
              agent: false,
              headers: { ...headers, 'user-agent': 'SentinelAPI-Monitor/1.0', accept: '*/*' },
              // Uses the checked address. The name stays in the URL for Host and TLS.
              lookup: (_hostname, lookupOptions, callback) => {
                if (lookupOptions.all) callback(null, [target]);
                else callback(null, target.address, target.family);
              },
            },
            resolvePromise,
          )
            .on('error', reject)
            .end();
        });
        const latencyMs = Math.round(performance.now() - startedAt);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response as AsyncIterable<Buffer>) {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= MAX_BODY_BYTES) break; // Leaving the loop closes the connection.
        }
        const body = Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString('utf8');
        const responseHeaders = Object.fromEntries(
          Object.entries(response.headers).map(([name, value]) => [
            name,
            [value ?? ''].flat().join(', '),
          ]),
        );
        return { status: response.statusCode ?? 0, latencyMs, headers: responseHeaders, body };
      } catch (error) {
        if (signal.aborted) throw new SafeHttpError('timeout');
        const code = error instanceof Error && 'code' in error ? String(error.code) : '';
        throw new SafeHttpError(/CERT|TLS|SSL|SELF_SIGNED/.test(code) ? 'tls' : 'connection');
      }
    },
  };
}
