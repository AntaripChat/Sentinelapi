import { randomUUID } from 'node:crypto';
import type { OrgRole, Project } from '@sentinelapi/shared';
import type { LightMyRequestResponse } from 'fastify';
import { expect, inject, vi } from 'vitest';
import { createApi } from '../src/create-api.js';
import type { EmailMessage } from '../src/modules/email/index.js';
import { loadApiConfig } from '../src/platform/config.js';
import { SafeHttpError, type SafeResponse } from '../src/platform/safe-http.js';

export const APP_URL = 'http://localhost:8088';
export const PASSWORD = 'violet-otter-canyon-42'; // gitleaks:allow (test data only)

export interface Account {
  id: string;
  email: string;
  token: string;
  cookie: string;
}

export interface Call {
  token?: string;
  org?: string;
  body?: object;
  ip?: string;
  cookie?: string;
  origin?: string;
}

/** A new client address for each call, so tests do not use up each other's rate limits. */
let nextIp = Math.floor(Math.random() * 60_000) * 256;
export function freshIp(): string {
  nextIp += 256;
  return `10.${(nextIp >> 16) & 255}.${(nextIp >> 8) & 255}.1`;
}

export function refreshCookie(response: LightMyRequestResponse): string {
  const cookie = response.cookies.find((c) => c.name === 'sentinel_refresh');
  return cookie ? `sentinel_refresh=${cookie.value}` : '';
}

/** The real API with real PostgreSQL and Redis. Only the clock and the mailbox are replaced. */
export async function startApi({ bypassRowSecurity = false } = {}) {
  const services = inject('services');
  const inbox: EmailMessage[] = [];
  /** The internet as far as these tests are concerned: address to page content. */
  const pages = new Map<string, string>();
  let offsetMs = 0;
  const config = loadApiConfig({
    APP_ENV: 'test',
    APP_URL,
    PORT: '0',
    LOG_LEVEL: 'silent',
    DATABASE_URL_APP: bypassRowSecurity ? services.databaseSystem : services.databaseApp,
    DATABASE_URL_SYSTEM: services.databaseSystem,
    REDIS_QUEUE_URL: services.redis,
    REDIS_CACHE_URL: services.redis,
    JWT_SECRET: 'test-only-'.repeat(5),
  });
  const app = await createApi(config, {
    now: () => new Date(Date.now() + offsetMs),
    email: {
      send: (message) => {
        inbox.push(message);
        return Promise.resolve();
      },
    },
    http: {
      assertAllowed: () => Promise.resolve(),
      get: (url): Promise<SafeResponse> => {
        const body = pages.get(url);
        return body === undefined
          ? Promise.reject(new SafeHttpError('dns'))
          : Promise.resolve({ status: 200, latencyMs: 1, headers: {}, body });
      },
    },
  });
  // A load balancer would wait for this too.
  await vi.waitFor(async () => expect((await app.inject('/health/ready')).statusCode).toBe(200), {
    timeout: 10_000,
  });

  async function call(method: string, path: string, options: Call = {}) {
    const { token, org, body, ip = freshIp(), cookie, origin } = options;
    return app.inject({
      method: method,
      url: `/api/v1${path}`,
      remoteAddress: ip,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(org && { 'x-organization-id': org }),
        ...(cookie && { cookie }),
        ...(origin && { origin }),
      },
      ...(body && { payload: body }),
    });
  }

  /** Calls and checks the status, so a failed preparation step is reported where it happened. */
  async function must<T>(status: number, ...args: Parameters<typeof call>): Promise<T> {
    const response = await call(...args);
    expect(response.statusCode, `${args[0]} ${args[1]}: ${response.body}`).toBe(status);
    return (response.body ? response.json() : undefined) as T;
  }

  function lastToken(to: string): string {
    const message = inbox.findLast((m) => m.to === to && m.text.includes('#token='));
    const token = /#token=([\w-]+)/.exec(message?.text ?? '')?.[1];
    if (!token) throw new Error(`no link was sent to ${to}`);
    return token;
  }

  async function createAccount(name = 'Test Person'): Promise<Account> {
    const email = `${randomUUID()}@example.com`;
    await must(202, 'POST', '/auth/register', { body: { name, email, password: PASSWORD } });
    const response = await call('POST', '/auth/verify-email', {
      body: { token: lastToken(email), password: PASSWORD },
    });
    expect(response.statusCode, response.body).toBe(200);
    const { accessToken, user } = response.json<{ accessToken: string; user: { id: string } }>();
    return { id: user.id, email, token: accessToken, cookie: refreshCookie(response) };
  }

  async function createOrganization(owner: Account, name = `Org ${randomUUID().slice(0, 8)}`) {
    return must<{ id: string; name: string; slug: string }>(201, 'POST', '/organizations', {
      token: owner.token,
      body: { name },
    });
  }

  async function addMember(org: string, owner: Account, role: OrgRole): Promise<Account> {
    const account = await createAccount(`The ${role}`);
    await must(201, 'POST', `/organizations/${org}/invitations`, {
      token: owner.token,
      body: { email: account.email, role },
    });
    await must(200, 'POST', '/invitations/accept', {
      token: account.token,
      body: { token: lastToken(account.email) },
    });
    return account;
  }

  const createProject = (org: string, account: Account, name = 'Shop') =>
    must<Project>(201, 'POST', '/projects', { token: account.token, org, body: { name } });

  return {
    app,
    inbox,
    pages,
    call,
    must,
    lastToken,
    createAccount,
    createOrganization,
    addMember,
    createProject,
    advance: (ms: number) => void (offsetMs += ms),
  };
}

export type Api = Awaited<ReturnType<typeof startApi>>;
