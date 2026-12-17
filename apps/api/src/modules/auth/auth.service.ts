import { createHash } from 'node:crypto';
import type { PrismaClient, RequestMeta, TokenPurpose, User } from '@sentinelapi/database';
import type { z } from 'zod';
import type { registerSchema } from '@sentinelapi/shared';
import { AppError, notFound } from '../../platform/errors.js';
import type { RateLimiter } from '../../platform/rate-limit.js';
import { createToken, hashToken } from '../../platform/tokens.js';
import { recordAccountEvent } from '../audit/index.js';
import type { EmailSender } from '../email/index.js';
import * as emails from './emails.js';
import { findPasswordWeakness, hashPassword, verifyPassword } from './password.js';
import type { createSessions } from './sessions.js';

const HOUR_MS = 3_600_000;
const TOKEN_LIFETIME_MS: Record<TokenPurpose, number> = {
  EMAIL_VERIFICATION: 24 * HOUR_MS,
  PASSWORD_RESET: HOUR_MS,
};

const LIMITS = {
  loginIp: { scope: 'login:ip', max: 20, windowSeconds: 900 },
  accountEmailIp: { scope: 'account-email:ip', max: 5, windowSeconds: 3600 },
  tokenIp: { scope: 'one-time-token:ip', max: 20, windowSeconds: 900 },
  passwordCheck: { scope: 'password-check:user', max: 10, windowSeconds: 900 },
};

export interface ClientInfo {
  ip: string;
  userAgent: string | undefined;
  meta: RequestMeta;
}

interface Dependencies {
  db: PrismaClient;
  leaveAllOrganizations(userId: string): Promise<{ ownsOrganization: boolean }>;
  email: EmailSender;
  limiter: RateLimiter;
  sessions: ReturnType<typeof createSessions>;
  appUrl: string;
  now: () => Date;
}

const wrongCredentials = () => new AppError(401, 'UNAUTHENTICATED', 'Wrong email or password');
const invalidLink = () =>
  new AppError(400, 'BAD_REQUEST', 'This link is not valid any more. Ask for a new one');

export type AuthService = ReturnType<typeof createAuthService>;

export function createAuthService(deps: Dependencies) {
  const { db, email, limiter, sessions, appUrl, now } = deps;

  function assertStrongPassword(password: string, user: { email: string; name: string }): void {
    const personal = [user.email.split('@')[0] ?? '', ...user.name.split(/\s+/)];
    const weakness = findPasswordWeakness(password, personal);
    if (weakness) throw new AppError(400, 'VALIDATION_FAILED', weakness);
  }

  async function issueToken(userId: string, purpose: TokenPurpose): Promise<string> {
    const { token, hash } = createToken();
    const at = now();
    await db.$transaction([
      // Only the newest link works.
      db.verificationToken.updateMany({
        where: { userId, purpose, usedAt: null },
        data: { usedAt: at },
      }),
      db.verificationToken.create({
        data: {
          userId,
          purpose,
          tokenHash: hash,
          expiresAt: new Date(at.getTime() + TOKEN_LIFETIME_MS[purpose]),
        },
      }),
    ]);
    return token;
  }

  async function findToken(token: string, purpose: TokenPurpose) {
    const found = await db.verificationToken.findFirst({
      where: {
        tokenHash: hashToken(token),
        purpose,
        usedAt: null,
        expiresAt: { gt: now() },
        user: { deletedAt: null },
      },
      include: { user: true },
    });
    if (!found) throw invalidLink();
    return found;
  }

  async function startSession(user: User, client: ClientInfo) {
    const session = await sessions.create(user.id, client.userAgent, client.meta.ipMasked);
    await recordAccountEvent(db, user.id, client.meta, {
      action: 'auth.login_succeeded',
      targetType: 'session',
      targetId: session.sessionId,
    });
    return { user, ...session };
  }

  /** Asks for the password again before something that cannot be undone. */
  async function confirmPassword(userId: string, password: string): Promise<User> {
    await limiter.consume(LIMITS.passwordCheck, userId);
    const user = await db.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw notFound();
    if (!(await verifyPassword(password, user.passwordHash))) {
      throw new AppError(403, 'FORBIDDEN', 'Wrong password');
    }
    return user;
  }

  return {
    confirmPassword,

    /** Gives the same answer, after the same work, whether or not the email has an account. */
    async register(input: z.infer<typeof registerSchema>, client: ClientInfo): Promise<void> {
      await limiter.consume(LIMITS.accountEmailIp, client.ip);
      assertStrongPassword(input.password, input);
      const passwordHash = await hashPassword(input.password);
      const { count } = await db.user.createMany({
        data: [{ email: input.email, name: input.name, passwordHash }],
        skipDuplicates: true,
      });
      const user = await db.user.findUniqueOrThrow({ where: { email: input.email } });
      if (count > 0) {
        await recordAccountEvent(db, user.id, client.meta, { action: 'auth.registered' });
      }
      // An unconfirmed account keeps its first password. Otherwise a stranger could register
      // again with their own password just before the real owner confirms.
      await email.send(
        user.emailVerifiedAt
          ? emails.accountExistsEmail(appUrl, user.email)
          : emails.verificationEmail(
              appUrl,
              user.email,
              await issueToken(user.id, 'EMAIL_VERIFICATION'),
            ),
      );
    },

    async resendVerification(address: string, client: ClientInfo): Promise<void> {
      await limiter.consume(LIMITS.accountEmailIp, client.ip);
      const user = await db.user.findFirst({
        where: { email: address, deletedAt: null, emailVerifiedAt: null },
      });
      if (!user) return;
      const token = await issueToken(user.id, 'EMAIL_VERIFICATION');
      await email.send(emails.verificationEmail(appUrl, user.email, token));
    },

    /**
     * Needs the link *and* the password. With the link alone, an attacker could sign up with a
     * victim's address and wait for the victim to click, ending up with a confirmed account.
     */
    async verifyEmail(token: string, password: string, client: ClientInfo) {
      await limiter.consume(LIMITS.tokenIp, client.ip);
      const found = await findToken(token, 'EMAIL_VERIFICATION');
      if (!(await verifyPassword(password, found.user.passwordHash))) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Wrong password');
      }
      const at = now();
      await db.$transaction(async (tx) => {
        const { count } = await tx.verificationToken.updateMany({
          where: { id: found.id, usedAt: null },
          data: { usedAt: at },
        });
        if (count === 0) throw invalidLink();
        await tx.user.update({ where: { id: found.userId }, data: { emailVerifiedAt: at } });
        await recordAccountEvent(tx, found.userId, client.meta, { action: 'auth.email_verified' });
      });
      return startSession(found.user, client);
    },

    async login(address: string, password: string, client: ClientInfo) {
      await limiter.consume(LIMITS.loginIp, client.ip);
      // Slowing down one address from one network barely affects the real owner elsewhere. The
      // higher account-wide threshold catches guessing spread over many networks.
      const account = createHash('sha256').update(address).digest('hex');
      const accountAndNetwork = `${account}:${client.meta.ipMasked ?? 'unknown'}`;
      await limiter.assertNotDelayed('login', accountAndNetwork);
      await limiter.assertNotDelayed('login-account', account);

      const user = await db.user.findFirst({ where: { email: address, deletedAt: null } });
      if (!(await verifyPassword(password, user?.passwordHash ?? null)) || !user) {
        await limiter.recordFailure('login', accountAndNetwork);
        await limiter.recordFailure('login-account', account, { freeAttempts: 50 });
        await recordAccountEvent(db, user?.id ?? null, client.meta, {
          action: 'auth.login_failed',
        });
        throw wrongCredentials();
      }
      await limiter.clearFailures('login', accountAndNetwork);
      await limiter.clearFailures('login-account', account);
      if (!user.emailVerifiedAt) {
        throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Confirm your email address first');
      }
      return startSession(user, client);
    },

    async forgotPassword(address: string, client: ClientInfo): Promise<void> {
      await limiter.consume(LIMITS.accountEmailIp, client.ip);
      const user = await db.user.findFirst({ where: { email: address, deletedAt: null } });
      if (!user) return;
      const token = await issueToken(user.id, 'PASSWORD_RESET');
      await email.send(emails.passwordResetEmail(appUrl, user.email, token));
    },

    async resetPassword(token: string, password: string, client: ClientInfo): Promise<void> {
      await limiter.consume(LIMITS.tokenIp, client.ip);
      const { id, user } = await findToken(token, 'PASSWORD_RESET');
      assertStrongPassword(password, user);
      const passwordHash = await hashPassword(password);
      const at = now();
      await db.$transaction(async (tx) => {
        const { count } = await tx.verificationToken.updateMany({
          where: { id, usedAt: null },
          data: { usedAt: at },
        });
        if (count === 0) throw invalidLink();
        // Any other open link is cancelled, and every device is signed out.
        await tx.verificationToken.updateMany({
          where: { userId: user.id, usedAt: null },
          data: { usedAt: at },
        });
        await tx.session.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: at },
        });
        await tx.user.update({
          where: { id: user.id },
          // Opening the link also proves that the address is theirs.
          data: { passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? at },
        });
        await recordAccountEvent(tx, user.id, client.meta, { action: 'auth.password_reset' });
      });
      await email.send(emails.passwordChangedEmail(appUrl, user.email));
    },

    async changePassword(
      current: { id: string; sessionId: string },
      input: { currentPassword: string; newPassword: string },
      meta: RequestMeta,
    ): Promise<void> {
      const user = await confirmPassword(current.id, input.currentPassword);
      assertStrongPassword(input.newPassword, user);
      const passwordHash = await hashPassword(input.newPassword);
      const at = now();
      await db.$transaction(async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
        await tx.session.updateMany({
          where: { userId: user.id, revokedAt: null, id: { not: current.sessionId } },
          data: { revokedAt: at },
        });
        await recordAccountEvent(tx, user.id, meta, { action: 'auth.password_changed' });
      });
      await email.send(emails.passwordChangedEmail(appUrl, user.email));
    },

    async logout(refreshToken: string, meta: RequestMeta): Promise<void> {
      const session = await sessions.revokeByToken(refreshToken);
      if (!session) return;
      await recordAccountEvent(db, session.userId, meta, {
        action: 'session.revoked',
        targetType: 'session',
        targetId: session.id,
      });
    },

    async revokeSession(userId: string, sessionId: string, meta: RequestMeta): Promise<void> {
      if (!(await sessions.revoke(userId, sessionId))) throw notFound();
      await recordAccountEvent(db, userId, meta, {
        action: 'session.revoked',
        targetType: 'session',
        targetId: sessionId,
      });
    },

    async profile(userId: string): Promise<User> {
      return db.user.findUniqueOrThrow({ where: { id: userId } });
    },

    async updateProfile(userId: string, name: string): Promise<User> {
      return db.user.update({ where: { id: userId }, data: { name } });
    },

    async deleteAccount(userId: string, password: string, meta: RequestMeta): Promise<void> {
      await confirmPassword(userId, password);
      const { ownsOrganization } = await deps.leaveAllOrganizations(userId);
      if (ownsOrganization) {
        throw new AppError(
          409,
          'CONFLICT',
          'Transfer or delete the organizations you own before deleting your account',
        );
      }
      const at = now();
      await db.$transaction(async (tx) => {
        await tx.session.updateMany({ where: { userId }, data: { revokedAt: at } });
        await tx.verificationToken.deleteMany({ where: { userId } });
        // The row stays so that old references still resolve, but nothing personal remains.
        await tx.user.update({
          where: { id: userId },
          data: {
            email: `deleted-${userId}@invalid`,
            name: 'Deleted user',
            passwordHash: 'deleted',
            deletedAt: at,
          },
        });
        await recordAccountEvent(tx, userId, meta, { action: 'auth.account_deleted' });
      });
    },
  };
}
