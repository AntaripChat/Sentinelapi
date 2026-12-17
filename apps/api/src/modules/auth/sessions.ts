import type { PrismaClient, RequestMeta } from '@sentinelapi/database';
import type { CurrentUser } from '../../platform/route-access.js';
import { createToken, hashToken } from '../../platform/tokens.js';
import { recordAccountEvent } from '../audit/index.js';
import type { createAccessTokens } from './access-token.js';

const DAY_MS = 86_400_000;
export const SESSION_DAYS = 30;
/** Two tabs may refresh at the same moment; the slower one sends a token that was just replaced. */
const REUSE_GRACE_MS = 10_000;
const LAST_USED_PRECISION_MS = 5 * 60_000;

export interface RefreshResult {
  userId: string;
  sessionId: string;
  /** Null when another tab already received the new token. */
  newRefreshToken: string | null;
}

export function createSessions(
  db: PrismaClient,
  accessTokens: ReturnType<typeof createAccessTokens>,
  now: () => Date,
) {
  return {
    async create(userId: string, userAgent: string | undefined, ipMasked: string | null) {
      const { token, hash } = createToken();
      const session = await db.session.create({
        data: {
          userId,
          refreshTokenHash: hash,
          userAgent: userAgent?.slice(0, 300) ?? null,
          ipMasked,
          expiresAt: new Date(now().getTime() + SESSION_DAYS * DAY_MS),
        },
        select: { id: true },
      });
      return { sessionId: session.id, refreshToken: token };
    },

    /** Swaps a refresh token for a new one. An old token used again ends the session. */
    async refresh(token: string, meta: RequestMeta): Promise<RefreshResult | null> {
      const at = now();
      const usedHash = hashToken(token);
      const usable = { revokedAt: null, expiresAt: { gt: at }, user: { deletedAt: null } };

      const next = createToken();
      // The condition on the current hash means only one of two simultaneous requests can win.
      const [rotated] = await db.session.updateManyAndReturn({
        where: { refreshTokenHash: usedHash, ...usable },
        data: {
          refreshTokenHash: next.hash,
          previousTokenHash: usedHash,
          rotatedAt: at,
          lastUsedAt: at,
        },
        select: { id: true, userId: true },
      });
      if (rotated) {
        return { userId: rotated.userId, sessionId: rotated.id, newRefreshToken: next.token };
      }

      const replayed = await db.session.findFirst({
        where: { previousTokenHash: usedHash, ...usable },
        select: { id: true, userId: true, rotatedAt: true },
      });
      if (!replayed) return null;
      if (replayed.rotatedAt && at.getTime() - replayed.rotatedAt.getTime() <= REUSE_GRACE_MS) {
        return { userId: replayed.userId, sessionId: replayed.id, newRefreshToken: null };
      }
      await db.session.update({ where: { id: replayed.id }, data: { revokedAt: at } });
      await recordAccountEvent(db, replayed.userId, meta, {
        action: 'session.token_reuse_detected',
        targetType: 'session',
        targetId: replayed.id,
      });
      return null;
    },

    async authenticate(accessToken: string): Promise<CurrentUser | null> {
      const claims = await accessTokens.verify(accessToken);
      if (!claims) return null;
      const at = now();
      const session = await db.session.findFirst({
        where: {
          id: claims.sessionId,
          userId: claims.userId,
          revokedAt: null,
          expiresAt: { gt: at },
          user: { deletedAt: null },
        },
        select: { id: true, userId: true, lastUsedAt: true },
      });
      if (!session) return null;
      if (at.getTime() - session.lastUsedAt.getTime() > LAST_USED_PRECISION_MS) {
        await db.session.updateMany({ where: { id: session.id }, data: { lastUsedAt: at } });
      }
      return { id: session.userId, sessionId: session.id };
    },

    async revokeByToken(token: string): Promise<{ id: string; userId: string } | null> {
      const hash = hashToken(token);
      const [session] = await db.session.updateManyAndReturn({
        where: { OR: [{ refreshTokenHash: hash }, { previousTokenHash: hash }], revokedAt: null },
        data: { revokedAt: now() },
        select: { id: true, userId: true },
      });
      return session ?? null;
    },

    list: (userId: string) =>
      db.session.findMany({
        where: { userId, revokedAt: null, expiresAt: { gt: now() } },
        orderBy: { lastUsedAt: 'desc' },
        take: 100,
      }),

    async revoke(userId: string, sessionId: string): Promise<boolean> {
      const { count } = await db.session.updateMany({
        where: { id: sessionId, userId, revokedAt: null },
        data: { revokedAt: now() },
      });
      return count > 0;
    },
  };
}
