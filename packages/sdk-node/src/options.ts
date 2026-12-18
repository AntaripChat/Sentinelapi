import type { SentinelEvent } from './event.js';

export interface SentinelOptions {
  /** Create one in the project's "API keys" page. Keep it out of your code. */
  apiKey: string | undefined;
  /** Address of your SentinelAPI server, such as https://sentinel.example.com */
  endpoint: string;
  /** Must match the environment the key was created for. */
  environment: 'development' | 'staging' | 'production';
  /** Turns everything off, for example in tests. Default: true */
  enabled?: boolean;
  /** Longest wait before sending. Default: 5000 */
  flushIntervalMs?: number;
  /** Events per request, at most 500. Default: 500 */
  maxBatchSize?: number;
  /** Beyond this, the oldest events are dropped and counted. Default: 10000 */
  maxBufferSize?: number;
  /**
   * Reports configuration facts: routes, security header names, cookie flags. Used for security
   * findings. Default: true
   */
  posture?: boolean;
  /** Route patterns that are never reported, such as "/health". Default: none */
  ignoreRoutes?: readonly string[];
  /** Last chance to change an event, or to drop it by returning null. */
  beforeSend?: (event: SentinelEvent) => SentinelEvent | null;
  /** Told about problems of the SDK itself. They are never thrown into your app. */
  onError?: (error: Error) => void;
}

export interface Settings {
  url: string;
  postureUrl: string;
  posture: boolean;
  apiKey: string;
  environment: SentinelOptions['environment'];
  flushIntervalMs: number;
  maxBatchSize: number;
  maxBufferSize: number;
  ignoreRoutes: ReadonlySet<string>;
  beforeSend: SentinelOptions['beforeSend'];
}

const MAX_BATCH = 500;
const ENVIRONMENTS = new Set(['development', 'staging', 'production']);

const between = (value: number | undefined, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.floor(value)))
    : fallback;

/** Throws an error that explains what to fix. The plugin catches it and switches itself off. */
export function resolveOptions(options: SentinelOptions): Settings {
  const { apiKey, endpoint, environment } = options;
  if (!apiKey) throw new Error('apiKey is missing');
  // Checked again here for callers without TypeScript.
  if (!ENVIRONMENTS.has(environment)) {
    throw new Error('environment must be "development", "staging" or "production"');
  }
  if (!URL.canParse(endpoint) || !/^https?:/.test(endpoint)) {
    throw new Error('endpoint must be an address such as https://sentinel.example.com');
  }
  return {
    url: new URL('/api/v1/ingestion/events', endpoint).href,
    postureUrl: new URL('/api/v1/ingestion/posture', endpoint).href,
    posture: options.posture !== false,
    apiKey,
    environment,
    flushIntervalMs: between(options.flushIntervalMs, 5_000, 100, 60_000),
    maxBatchSize: between(options.maxBatchSize, MAX_BATCH, 1, MAX_BATCH),
    maxBufferSize: between(options.maxBufferSize, 10_000, 1, 1_000_000),
    ignoreRoutes: new Set(options.ignoreRoutes ?? []),
    beforeSend: options.beforeSend,
  };
}
