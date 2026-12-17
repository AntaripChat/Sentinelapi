import {
  accessTokenSchema,
  changePasswordSchema,
  confirmPasswordSchema,
  emailOnlySchema,
  idParamsSchema,
  loginResponseSchema,
  loginSchema,
  messageSchema,
  registerSchema,
  resetPasswordSchema,
  sessionListSchema,
  updateProfileSchema,
  userSchema,
  verifyEmailSchema,
} from '@sentinelapi/shared';
import type { User } from '@sentinelapi/database';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../platform/errors.js';
import { requestMeta, requireUser } from '../../platform/route-access.js';
import { ACCESS_TOKEN_SECONDS, type createAccessTokens } from './access-token.js';
import type { AuthService, ClientInfo } from './auth.service.js';
import { SESSION_DAYS, type createSessions } from './sessions.js';

interface Options {
  service: AuthService;
  sessions: ReturnType<typeof createSessions>;
  accessTokens: ReturnType<typeof createAccessTokens>;
  appUrl: string;
}

const publicRoute = { access: 'public' as const };
const userRoute = { access: 'user' as const };
const noContent = { 204: z.undefined() };

const presentUser = (user: User) => ({
  id: user.id,
  email: user.email,
  name: user.name,
  createdAt: user.createdAt.toISOString(),
});

const clientInfo = (request: FastifyRequest): ClientInfo => ({
  ip: request.ip,
  userAgent: request.headers['user-agent'],
  meta: requestMeta(request),
});

export const authRoutes: FastifyPluginCallbackZod<Options> = (app, options, done) => {
  const { service, sessions, accessTokens } = options;
  const origin = new URL(options.appUrl).origin;
  const secure = origin.startsWith('https:');
  // The "__Secure-" prefix makes browsers refuse the cookie unless it came over HTTPS.
  const cookieName = `${secure ? '__Secure-' : ''}sentinel_refresh`;
  const cookieOptions = {
    path: '/api/v1/auth',
    httpOnly: true,
    sameSite: 'strict',
    secure,
  } as const;

  const setRefreshCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400 });

  /** Routes that act on the cookie alone must come from our own pages (CSRF). */
  const assertSameOrigin = (request: FastifyRequest) => {
    if (request.headers.origin !== origin) {
      throw new AppError(403, 'FORBIDDEN', 'This request came from another site');
    }
  };

  async function signedIn(
    reply: FastifyReply,
    result: { user: User; sessionId: string; refreshToken: string },
  ) {
    setRefreshCookie(reply, result.refreshToken);
    return {
      accessToken: await accessTokens.sign(result.user.id, result.sessionId),
      expiresIn: ACCESS_TOKEN_SECONDS,
      user: presentUser(result.user),
    };
  }

  // Tokens must never be stored by a browser or proxy cache.
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.post(
    '/auth/register',
    { config: publicRoute, schema: { body: registerSchema, response: { 202: messageSchema } } },
    async (request, reply) => {
      await service.register(request.body, clientInfo(request));
      return reply.code(202).send({ message: 'Check your email to finish signing up' });
    },
  );

  app.post(
    '/auth/resend-verification',
    { config: publicRoute, schema: { body: emailOnlySchema, response: { 202: messageSchema } } },
    async (request, reply) => {
      await service.resendVerification(request.body.email, clientInfo(request));
      return reply
        .code(202)
        .send({ message: 'If the address needs confirming, an email is on its way' });
    },
  );

  app.post(
    '/auth/verify-email',
    {
      config: publicRoute,
      schema: { body: verifyEmailSchema, response: { 200: loginResponseSchema } },
    },
    async (request, reply) => {
      const { token, password } = request.body;
      return signedIn(reply, await service.verifyEmail(token, password, clientInfo(request)));
    },
  );

  app.post(
    '/auth/login',
    { config: publicRoute, schema: { body: loginSchema, response: { 200: loginResponseSchema } } },
    async (request, reply) => {
      const { email, password } = request.body;
      return signedIn(reply, await service.login(email, password, clientInfo(request)));
    },
  );

  app.post(
    '/auth/refresh',
    { config: publicRoute, schema: { response: { 200: accessTokenSchema } } },
    async (request, reply) => {
      assertSameOrigin(request);
      const token = request.cookies[cookieName];
      const result = token ? await sessions.refresh(token, requestMeta(request)) : null;
      if (!result) {
        reply.clearCookie(cookieName, cookieOptions);
        throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
      }
      if (result.newRefreshToken) setRefreshCookie(reply, result.newRefreshToken);
      return {
        accessToken: await accessTokens.sign(result.userId, result.sessionId),
        expiresIn: ACCESS_TOKEN_SECONDS,
      };
    },
  );

  app.post(
    '/auth/logout',
    { config: publicRoute, schema: { response: noContent } },
    async (request, reply) => {
      assertSameOrigin(request);
      const token = request.cookies[cookieName];
      if (token) await service.logout(token, requestMeta(request));
      return reply.clearCookie(cookieName, cookieOptions).code(204).send();
    },
  );

  app.post(
    '/auth/forgot-password',
    { config: publicRoute, schema: { body: emailOnlySchema, response: { 202: messageSchema } } },
    async (request, reply) => {
      await service.forgotPassword(request.body.email, clientInfo(request));
      return reply
        .code(202)
        .send({ message: 'If the address has an account, an email is on its way' });
    },
  );

  app.post(
    '/auth/reset-password',
    { config: publicRoute, schema: { body: resetPasswordSchema, response: noContent } },
    async (request, reply) => {
      const { token, password } = request.body;
      await service.resetPassword(token, password, clientInfo(request));
      return reply.code(204).send();
    },
  );

  app.get(
    '/me',
    { config: userRoute, schema: { response: { 200: userSchema } } },
    async (request) => presentUser(await service.profile(requireUser(request).id)),
  );

  app.patch(
    '/me',
    { config: userRoute, schema: { body: updateProfileSchema, response: { 200: userSchema } } },
    async (request) =>
      presentUser(await service.updateProfile(requireUser(request).id, request.body.name)),
  );

  app.delete(
    '/me',
    { config: userRoute, schema: { body: confirmPasswordSchema, response: noContent } },
    async (request, reply) => {
      const { id } = requireUser(request);
      await service.deleteAccount(id, request.body.password, requestMeta(request));
      return reply.code(204).send();
    },
  );

  app.post(
    '/me/change-password',
    { config: userRoute, schema: { body: changePasswordSchema, response: noContent } },
    async (request, reply) => {
      await service.changePassword(requireUser(request), request.body, requestMeta(request));
      return reply.code(204).send();
    },
  );

  app.get(
    '/me/sessions',
    { config: userRoute, schema: { response: { 200: sessionListSchema } } },
    async (request) => {
      const user = requireUser(request);
      const rows = await sessions.list(user.id);
      return {
        data: rows.map((row) => ({
          id: row.id,
          current: row.id === user.sessionId,
          userAgent: row.userAgent,
          ipMasked: row.ipMasked,
          createdAt: row.createdAt.toISOString(),
          lastUsedAt: row.lastUsedAt.toISOString(),
        })),
      };
    },
  );

  app.delete(
    '/me/sessions/:id',
    { config: userRoute, schema: { params: idParamsSchema, response: noContent } },
    async (request, reply) => {
      await service.revokeSession(requireUser(request).id, request.params.id, requestMeta(request));
      return reply.code(204).send();
    },
  );
  done();
};
