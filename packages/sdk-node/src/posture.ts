import type { FastifyReply, FastifyRequest, RouteOptions } from 'fastify';

/** Plugins whose presence tells something about security. Looked up by name only. */
const KNOWN_PLUGINS = [
  '@fastify/helmet',
  '@fastify/rate-limit',
  '@fastify/cors',
  '@fastify/csrf-protection',
  '@fastify/swagger',
  '@fastify/swagger-ui',
  '@fastify/auth',
  '@fastify/jwt',
  '@fastify/cookie',
  '@fastify/session',
];

/** Only these header names are counted. Values are never kept, apart from the flags below. */
const COUNTED = new Set([
  'strict-transport-security',
  'x-content-type-options',
  'x-frame-options',
  'content-security-policy',
  'x-powered-by',
  'access-control-allow-origin',
]);
const RATE_LIMIT_HEADER = /^(x-)?ratelimit-(limit|remaining|reset|policy)$/;
const CREDENTIAL_HEADERS = [
  'authorization',
  'cookie',
  'x-api-key',
  'api-key',
  'proxy-authorization',
];
const MAX_ORIGINS = 20;

interface Route {
  method: string;
  url: string;
  hasBodySchema: boolean;
  hasQuerySchema: boolean;
  anonymousSuccess: boolean;
}

export type PostureReport = ReturnType<Posture['report']>;

/**
 * Watches the app's configuration: its routes, the security headers on its answers, and the flags of
 * the cookies it sets. Nothing about the content of requests or answers is kept.
 */
export class Posture {
  readonly #routes = new Map<string, Route>();
  #plugins: string[] = [];
  #sampled = 0;
  #https = 0;
  #http = 0;
  readonly #headerCounts: Record<string, number> = {};
  #hstsMaxAgeMin: number | null = null;
  #serverHeaderHasVersion = false;
  #corsWildcard = false;
  #corsCredentials = false;
  /** Different origins that were repeated back as allowed. Kept as a count only. */
  readonly #echoedOrigins = new Set<string>();
  readonly #cookies = { total: 0, withoutSecure: 0, withoutHttpOnly: 0, withoutSameSite: 0 };
  #status429 = 0;

  addRoute(route: RouteOptions): void {
    for (const method of [route.method].flat()) {
      if (method === 'HEAD') continue;
      const schema = (route.schema ?? {}) as { body?: unknown; querystring?: unknown };
      this.#routes.set(`${method} ${route.url}`, {
        method,
        url: route.url,
        hasBodySchema: schema.body !== undefined,
        hasQuerySchema: schema.querystring !== undefined,
        anonymousSuccess: false,
      });
    }
  }

  findPlugins(hasPlugin: (name: string) => boolean): void {
    this.#plugins = KNOWN_PLUGINS.filter((name) => hasPlugin(name));
  }

  observe(request: FastifyRequest, reply: FastifyReply): void {
    this.#sampled += 1;
    if (request.protocol === 'https') this.#https += 1;
    else this.#http += 1;
    const status = reply.statusCode;
    if (status === 429) this.#status429 += 1;

    const headers = reply.getHeaders();
    for (const rawName of Object.keys(headers)) {
      const name = rawName.toLowerCase();
      if (COUNTED.has(name) || RATE_LIMIT_HEADER.test(name)) {
        this.#headerCounts[name] = (this.#headerCounts[name] ?? 0) + 1;
      }
    }
    const value = (name: string) => {
      const found = headers[name];
      return typeof found === 'string'
        ? found
        : Array.isArray(found)
          ? found.join(', ')
          : undefined;
    };

    const hsts = /max-age=(\d+)/i.exec(value('strict-transport-security') ?? '')?.[1];
    if (hsts !== undefined) {
      this.#hstsMaxAgeMin = Math.min(this.#hstsMaxAgeMin ?? Infinity, Number(hsts));
    }
    if (/\d/.test(value('server') ?? '')) this.#serverHeaderHasVersion = true;

    const allowOrigin = value('access-control-allow-origin');
    const origin = request.headers.origin;
    if (allowOrigin === '*') this.#corsWildcard = true;
    else if (allowOrigin && origin === allowOrigin && this.#echoedOrigins.size < MAX_ORIGINS) {
      this.#echoedOrigins.add(origin);
    }
    if (allowOrigin && value('access-control-allow-credentials') === 'true') {
      this.#corsCredentials = true;
    }

    const cookies = headers['set-cookie'];
    for (const cookie of cookies === undefined ? [] : [cookies].flat()) {
      // Only the attribute names after the first ";" are looked at.
      const attributes = String(cookie)
        .split(';')
        .slice(1)
        .map((part) => part.trim().split('=')[0]?.toLowerCase());
      this.#cookies.total += 1;
      if (!attributes.includes('secure')) this.#cookies.withoutSecure += 1;
      if (!attributes.includes('httponly')) this.#cookies.withoutHttpOnly += 1;
      if (!attributes.includes('samesite')) this.#cookies.withoutSameSite += 1;
    }

    const route = this.#routes.get(`${request.method} ${request.routeOptions.url ?? ''}`);
    const anonymous = CREDENTIAL_HEADERS.every((name) => request.headers[name] === undefined);
    if (route && anonymous && status >= 200 && status < 300) route.anonymousSuccess = true;
  }

  report() {
    return {
      routes: [...this.#routes.values()].slice(0, 2_000).map((route) => ({ ...route })),
      plugins: [...this.#plugins],
      responses: {
        sampled: this.#sampled,
        httpsRequests: this.#https,
        httpRequests: this.#http,
        headerCounts: { ...this.#headerCounts },
        hstsMaxAgeMin: this.#hstsMaxAgeMin,
        serverHeaderHasVersion: this.#serverHeaderHasVersion,
        cors: {
          wildcard: this.#corsWildcard,
          credentials: this.#corsCredentials,
          echoedOrigins: this.#echoedOrigins.size,
        },
        cookies: { ...this.#cookies },
        status429: this.#status429,
      },
    };
  }

  /**
   * Changes only when something a rule looks at changes, not with every request. A report is sent
   * when this changes, and at least once a day.
   */
  signature(): string {
    const report = this.report();
    const { sampled } = report.responses;
    const level = (count: number) => (count === 0 ? 0 : count >= sampled * 0.9 ? 2 : 1);
    return JSON.stringify({
      routes: report.routes,
      plugins: report.plugins,
      headers: Object.entries(report.responses.headerCounts).map(([name, count]) => [
        name,
        level(count),
      ]),
      https: report.responses.httpsRequests > 0,
      http: report.responses.httpRequests > 0,
      hsts: report.responses.hstsMaxAgeMin,
      server: report.responses.serverHeaderHasVersion,
      cors: {
        ...report.responses.cors,
        echoedOrigins: Math.min(3, report.responses.cors.echoedOrigins),
      },
      cookies: Object.entries(report.responses.cookies).map(([name, count]) => [name, count > 0]),
      limited: report.responses.status429 > 0,
    });
  }
}
