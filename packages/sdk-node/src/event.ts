export type ErrorCategory =
  | 'NONE'
  | 'VALIDATION'
  | 'AUTHENTICATION'
  | 'AUTHORIZATION'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'CLIENT_OTHER'
  | 'SERVER'
  | 'TIMEOUT'
  | 'ABORTED';

/** Everything that is reported about one request. There is nothing else. */
export interface SentinelEvent {
  occurredAt: string;
  method: string;
  /** The pattern, such as "/users/:id", never the address that was requested. */
  route: string;
  status: number;
  durationMs: number;
  errorCategory: ErrorCategory;
  correlationId?: string;
}

const BY_STATUS: Record<number, ErrorCategory> = {
  400: 'VALIDATION',
  401: 'AUTHENTICATION',
  403: 'AUTHORIZATION',
  404: 'NOT_FOUND',
  408: 'TIMEOUT',
  422: 'VALIDATION',
  429: 'RATE_LIMITED',
  504: 'TIMEOUT',
};

export function categorize(status: number): ErrorCategory {
  if (status < 400) return 'NONE';
  return BY_STATUS[status] ?? (status >= 500 ? 'SERVER' : 'CLIENT_OTHER');
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Request IDs often come from the caller, who could put anything into them. */
export function safeCorrelationId(id: unknown): string | undefined {
  return typeof id === 'string' && SAFE_ID.test(id) ? id : undefined;
}
