import { createHash } from 'node:crypto';
import { TenantScope, withTenant, type PrismaClient } from '@sentinelapi/database';
import type { PostureReport } from '@sentinelapi/shared';
import type { PostureJob } from '../ingestion/index.js';
import { createScan } from './scan.js';
import type { ScanQueue } from './scan-queue.js';

/** At most one scan for changed configuration per environment in this time. */
const SCAN_PAUSE_MS = 10 * 60_000;

/** The parts that rules look at, so a report with more requests but nothing new is not "new". */
function normalized(posture: PostureReport) {
  const { sampled } = posture.responses;
  const level = (count: number) => (count === 0 ? 0 : count >= sampled * 0.9 ? 2 : 1);
  return JSON.stringify({
    routes: posture.routes.toSorted((a, b) =>
      `${a.method} ${a.url}`.localeCompare(`${b.method} ${b.url}`),
    ),
    plugins: posture.plugins.toSorted(),
    headers: Object.entries(posture.responses.headerCounts)
      .map(([name, count]) => [name, level(count)])
      .sort(),
    https: posture.responses.httpsRequests > 0,
    http: posture.responses.httpRequests > 0,
    hsts: posture.responses.hstsMaxAgeMin,
    server: posture.responses.serverHeaderHasVersion,
    cors: {
      ...posture.responses.cors,
      echoedOrigins: Math.min(3, posture.responses.cors.echoedOrigins),
    },
    cookies: Object.entries(posture.responses.cookies).map(([name, count]) => [name, count > 0]),
    limited: posture.responses.status429 > 0,
  });
}

/** Saves a report. When the configuration changed, it also asks for a scan. */
export async function storePosture(db: PrismaClient, scans: ScanQueue, job: PostureJob) {
  const { organizationId, environmentId, posture } = job;
  const at = new Date(job.receivedAt);
  const contentHash = new Uint8Array(createHash('sha256').update(normalized(posture)).digest());
  const scan = await withTenant(db, TenantScope.forJob(organizationId), async (tx) => {
    const known = await tx.postureSnapshot.findFirst({ where: { environmentId, contentHash } });
    if (known) {
      // Keeps the newest numbers, which explain the finding best.
      await tx.postureSnapshot.update({
        where: { id: known.id },
        data: { data: posture, lastSeenAt: at },
      });
      return null;
    }
    await tx.postureSnapshot.create({
      data: {
        organizationId,
        environmentId,
        contentHash,
        data: posture,
        firstSeenAt: at,
        lastSeenAt: at,
      },
    });
    const recent = await tx.securityScan.findFirst({
      where: {
        environmentId,
        trigger: 'POSTURE_CHANGED',
        createdAt: { gt: new Date(at.getTime() - SCAN_PAUSE_MS) },
      },
      select: { id: true },
    });
    return recent
      ? null
      : createScan(tx, { organizationId, environmentId }, 'POSTURE_CHANGED', null);
  });
  if (scan) await scans.add({ organizationId, scanId: scan.id, includeSafeChecks: false });
}
