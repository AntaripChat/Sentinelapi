import { can, idSchema, type Permission } from '@sentinelapi/shared';
import { TenantContext, type Membership, type RequestMeta } from '@sentinelapi/database';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError, notFound } from './errors.js';
import { maskIp } from './ip.js';

/** What an ingestion key stands for. */
export interface IngestionKey {
  id: string;
  organizationId: string;
  environmentId: string;
  environmentType: 'DEVELOPMENT' | 'STAGING' | 'PRODUCTION';
  monitoringEnabled: boolean;
}

/**
 * Who may call a route.
 * - `public`: anyone
 * - `internal`: only the private network; Nginx must not forward it
 * - `api_key`: an SDK with a valid ingestion key
 * - `user`: anyone signed in
 * - `{ permission }`: a member of the organization in `X-Organization-Id` with that permission
 * - `{ permission, organizationFrom: 'path' }`: the same, with the organization in `:id`
 */
export type RouteAccess =
  | 'public'
  | 'internal'
  | 'api_key'
  | 'user'
  | { permission: Permission; organizationFrom?: 'path' };

export interface CurrentUser {
  id: string;
  sessionId: string;
}

/** Each server mode provides only the part it needs. */
export interface AccessControl {
  users?: UserAccess;
  /** Returns null for an unknown, revoked or wrong key. */
  authenticateApiKey?: (key: string) => Promise<IngestionKey | null>;
}

export interface UserAccess {
  /** Returns null for a missing, altered or expired token, or a revoked session. */
  authenticate(accessToken: string): Promise<CurrentUser | null>;
  findMembership(organizationId: string, userId: string): Promise<Membership | null>;
  /** Called for each signed-in request, for the per-user rate limit. */
  countRequest(userId: string): Promise<void>;
}

export interface DeclaredRoute {
  method: string;
  url: string;
  access: RouteAccess;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
  }
  interface FastifyInstance {
    /** Every route with its access rule. The isolation tests read this list. */
    declaredRoutes: DeclaredRoute[];
  }
  interface FastifyRequest {
    currentUser: CurrentUser | null;
    tenantContext: TenantContext | null;
    ingestionKey: IngestionKey | null;
  }
}

export function requestMeta(request: FastifyRequest): RequestMeta {
  return { requestId: request.id, ipMasked: maskIp(request.ip) };
}

/** The signed-in user. Safe on every route that is not `public` or `internal`. */
export function requireUser(request: FastifyRequest): CurrentUser {
  if (!request.currentUser) throw new Error('Route has no signed-in user: check config.access');
  return request.currentUser;
}

/** The verified tenant. Safe on every route with a permission. */
export function requireTenant(request: FastifyRequest): TenantContext {
  if (!request.tenantContext) throw new Error('Route has no tenant: check config.access');
  return request.tenantContext;
}

/** The verified key. Safe on every `api_key` route. */
export function requireIngestionKey(request: FastifyRequest): IngestionKey {
  if (!request.ingestionKey) throw new Error('Route has no key: check config.access');
  return request.ingestionKey;
}

function organizationIdFrom(request: FastifyRequest, source: 'path' | 'header'): string {
  if (source === 'path') {
    const id = idSchema.safeParse((request.params as { id?: unknown }).id);
    if (!id.success) throw notFound();
    return id.data;
  }
  const header = idSchema.safeParse(request.headers['x-organization-id']);
  if (!header.success) {
    throw new AppError(400, 'BAD_REQUEST', 'The X-Organization-Id header must be a valid ID');
  }
  return header.data;
}

/** Checks access before the body is read, and stops start-up if a route forgot to declare it. */
export function registerRouteAccess(app: FastifyInstance, control: AccessControl = {}): void {
  const declaredRoutes: DeclaredRoute[] = [];
  app.decorate('declaredRoutes', declaredRoutes);
  app.decorateRequest('currentUser', null);
  app.decorateRequest('tenantContext', null);
  app.decorateRequest('ingestionKey', null);

  app.addHook('onRoute', (route) => {
    const access = route.config?.access;
    const name = `Route ${String(route.method)} ${route.url}`;
    if (!access) throw new Error(`${name} does not declare config.access`);
    for (const method of [route.method].flat()) {
      declaredRoutes.push({ method, url: route.url, access });
    }
    if (access === 'public' || access === 'internal') return;
    if (access === 'api_key' ? !control.authenticateApiKey : !control.users) {
      throw new Error(`${name} needs a kind of sign-in that this mode does not offer`);
    }
  });

  app.addHook('onRequest', async (request) => {
    const access = request.routeOptions.config.access;
    if (!access || access === 'public' || access === 'internal') return;
    const token = /^Bearer ([\w.-]+)$/.exec(request.headers.authorization ?? '')?.[1];

    if (access === 'api_key') {
      const key = token ? await control.authenticateApiKey?.(token) : null;
      if (!key) throw new AppError(401, 'INVALID_API_KEY', 'The API key is not valid');
      request.ingestionKey = key;
      return;
    }

    const { users } = control;
    const user = token ? await users?.authenticate(token) : null;
    if (!users || !user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    request.currentUser = user;
    await users.countRequest(user.id);
    if (access === 'user') return;

    const organizationId = organizationIdFrom(request, access.organizationFrom ?? 'header');
    const membership = await users.findMembership(organizationId, user.id);
    if (!membership) throw notFound();
    if (!can(membership.role, access.permission)) {
      throw new AppError(403, 'FORBIDDEN', 'Your role does not allow this');
    }
    request.tenantContext = TenantContext.fromMembership(membership, requestMeta(request));
  });
}
