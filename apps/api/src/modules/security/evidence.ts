import { randomUUID } from 'node:crypto';
import type {
  CheckResponse,
  Evidence,
  SafeChecks,
  TrafficEndpoint,
} from '@sentinelapi/security-engine';
import { postureSchema } from '@sentinelapi/shared';
import type { TenantTransaction } from '@sentinelapi/database';
import type { SafeHttpClient } from '../../platform/safe-http.js';
import { summarizeSpec } from './openapi.js';

const WEEK_MS = 7 * 86_400_000;
const DOCS_PATH = '/docs';
const TEST_ORIGIN = 'https://cors-check.sentinelapi.invalid';

/** Reads what is known about one environment. Missing parts stay missing. */
export async function gatherEvidence(
  tx: TenantTransaction,
  environmentId: string,
  now: Date,
): Promise<{ evidence: Evidence; target: { baseUrl: string; healthPath: string } | null }> {
  const since = new Date(now.getTime() - WEEK_MS);
  const environment = await tx.environment.findUniqueOrThrow({
    where: { id: environmentId },
    include: { monitoredTarget: true },
  });
  const snapshot = await tx.postureSnapshot.findFirst({
    where: { environmentId, lastSeenAt: { gte: since } },
    orderBy: { lastSeenAt: 'desc' },
  });
  const posture = snapshot && postureSchema.safeParse(snapshot.data);
  const spec = await tx.apiSpec.findFirst({
    where: { environmentId },
    orderBy: { createdAt: 'desc' },
  });

  const endpoints = await tx.endpoint.findMany({
    where: { environmentId, lastSeenAt: { gte: since } },
    select: { id: true, method: true, route: true },
  });
  const sums = await tx.endpointMetric.groupBy({
    by: ['endpointId'],
    where: { environmentId, granularity: 'HOUR', bucketStart: { gte: since } },
    _sum: { requestCount: true, rateLimitedCount: true },
  });
  const byId = new Map(sums.map((row) => [row.endpointId, row._sum]));
  const traffic: TrafficEndpoint[] = endpoints.map((endpoint) => ({
    method: endpoint.method,
    route: endpoint.route,
    // Hour rows lag up to five minutes behind; an endpoint seen this week counts at least once.
    requests: Math.max(1, byId.get(endpoint.id)?.requestCount ?? 0),
    rateLimited: byId.get(endpoint.id)?.rateLimitedCount ?? 0,
  }));

  const target = environment.monitoredTarget;
  return {
    evidence: {
      environment: environment.type,
      ...(posture?.success && { posture: posture.data }),
      ...(spec && { spec: summarizeSpec(spec.document as Record<string, unknown>) }),
      ...(traffic.length > 0 && { traffic }),
    },
    target:
      target?.verifiedAt && target.safeChecksEnabled
        ? { baseUrl: target.baseUrl, healthPath: target.healthPath }
        : null,
  };
}

/**
 * At most five harmless requests to a host whose owner proved control. No credentials, no
 * payloads, no write methods; redirects are not followed. A failed request just leaves its part out.
 */
export async function runSafeChecks(
  http: SafeHttpClient,
  target: { baseUrl: string; healthPath: string },
): Promise<SafeChecks> {
  const base = new URL(target.baseUrl);
  const at = (path: string) => new URL(path, base).href;
  const ask = async (
    url: string,
    options?: Parameters<SafeHttpClient['get']>[1],
  ): Promise<CheckResponse | undefined> => {
    try {
      const { status, headers, body } = await http.get(url, options);
      return { status, headers, body };
    } catch {
      return undefined;
    }
  };
  const plainUrl = new URL(target.healthPath, base);
  plainUrl.protocol = 'http:';

  const [health, notFound, preflight, plainHttp, docs] = await Promise.all([
    ask(at(target.healthPath)),
    ask(at(`/sentinelapi-check-${randomUUID()}`)),
    ask(at(target.healthPath), {
      method: 'OPTIONS',
      headers: { origin: TEST_ORIGIN, 'access-control-request-method': 'GET' },
    }),
    // Only meaningful when the host normally uses HTTPS.
    base.protocol === 'https:' ? ask(plainUrl.href) : Promise.resolve(undefined),
    ask(at(DOCS_PATH)),
  ]);
  return {
    baseUrl: base.origin,
    ...(health && { health }),
    ...(notFound && { notFound }),
    ...(preflight && { preflight: { ...preflight, testOrigin: TEST_ORIGIN } }),
    ...(plainHttp && { plainHttp }),
    ...(docs && { docs: { ...docs, path: DOCS_PATH } }),
  };
}
