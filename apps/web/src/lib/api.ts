import { accessTokenSchema, problemSchema, type Problem } from '@sentinelapi/shared';
import type { z } from 'zod';

/** A refused request, with the reason the server gave. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: Problem['code'] | 'NETWORK';
  readonly requestId: string | null;
  readonly fields: { path: string; message: string }[];

  constructor(status: number, problem: Problem | null) {
    super(problem?.title ?? 'The server could not be reached. Try again');
    this.name = 'ApiError';
    this.status = status;
    this.code = problem?.code ?? 'NETWORK';
    this.requestId = problem?.requestId ?? null;
    this.fields = problem?.errors ?? [];
  }
}

export type SessionState = 'unknown' | 'signedIn' | 'signedOut';

// The token lives in this variable and nowhere else, so nothing is left in browser storage.
let accessToken: string | null = null;
let state: SessionState = 'unknown';
const listeners = new Set<() => void>();
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('session');

function setSession(token: string | null): void {
  accessToken = token;
  state = token ? 'signedIn' : 'signedOut';
  listeners.forEach((listener) => listener());
}

// Signing out in one tab signs out the others.
channel?.addEventListener('message', () => setSession(null));

export const session = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: () => state,
  start: (token: string) => setSession(token),
  end() {
    setSession(null);
    channel?.postMessage('signed-out');
  },
};

async function send(
  method: string,
  path: string,
  init: { body?: unknown; org?: string | undefined },
) {
  try {
    return await fetch(`/api/v1${path}`, {
      method,
      headers: {
        ...(accessToken && { authorization: `Bearer ${accessToken}` }),
        ...(init.org && { 'x-organization-id': init.org }),
        ...(init.body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new ApiError(0, null);
  }
}

async function toError(response: Response): Promise<ApiError> {
  const problem = problemSchema.safeParse(await response.json().catch(() => null));
  return new ApiError(response.status, problem.success ? problem.data : null);
}

let refreshing: Promise<void> | null = null;

/** Gets a new access token with the cookie. Simultaneous calls, also from other tabs, take turns. */
export function refreshSession(): Promise<void> {
  const refresh = async () => {
    const response = await send('POST', '/auth/refresh', {});
    if (response.ok) setSession(accessTokenSchema.parse(await response.json()).accessToken);
    else if (response.status === 401) setSession(null);
    else throw await toError(response);
  };
  refreshing ??= navigator.locks.request('session-refresh', refresh).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

interface Options<T extends z.ZodType> {
  body?: unknown;
  org?: string;
  /** Checks the response, so a changed API is noticed here and not deep inside a page. */
  schema?: T;
}

export async function api<T extends z.ZodType = z.ZodUndefined>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  { body, org, schema }: Options<T> = {},
): Promise<z.infer<T>> {
  let response = await send(method, path, { body, org });
  if (response.status === 401 && accessToken) {
    await refreshSession();
    if (accessToken) response = await send(method, path, { body, org });
  }
  if (!response.ok) throw await toError(response);
  return (schema ? schema.parse(await response.json()) : undefined) as z.infer<T>;
}
