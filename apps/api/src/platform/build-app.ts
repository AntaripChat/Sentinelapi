import { randomUUID } from 'node:crypto';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Config } from './config.js';
import { registerErrorHandling } from './errors.js';
import { healthRoutes, type HealthChecks } from './health.js';
import { registerRouteAccess, type AccessControl } from './route-access.js';

const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BODY_LIMIT_BYTES = 64 * 1024;

export interface AppOptions {
  config: Pick<Config, 'APP_ENV' | 'LOG_LEVEL' | 'TRUSTED_PROXY_HOPS'>;
  mode: 'api' | 'ingest' | 'worker';
  checks: HealthChecks;
  /** Needed by any mode with routes for signed-in users. */
  access?: AccessControl;
  /** Replaces the log destination in tests. */
  logStream?: { write(line: string): void };
}

/** The base every mode shares: logging, request IDs, errors, headers, health checks. */
export async function buildApp({ config, mode, checks, access, logStream }: AppOptions) {
  const options = {
    bodyLimit: BODY_LIMIT_BYTES,
    // Hop 0 is the direct connection. With 0 trusted hops, X-Forwarded-For is ignored.
    trustProxy: (_address: string, hop: number) => hop < config.TRUSTED_PROXY_HOPS,
    genReqId: (request) => {
      const supplied = request.headers['x-request-id'];
      return typeof supplied === 'string' && SAFE_REQUEST_ID.test(supplied)
        ? supplied
        : `req_${randomUUID()}`;
    },
    logger: {
      level: config.LOG_LEVEL,
      base: { mode },
      ...(logStream && { stream: logStream }),
      serializers: {
        // The route pattern, not the raw URL: a path or query string may hold secrets.
        req: (request) => ({ method: request.method, route: request.routeOptions.url }),
        res: (reply) => ({ statusCode: reply.statusCode }),
      },
    },
  } satisfies FastifyServerOptions;

  const app = Fastify(options).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  registerRouteAccess(app, access);
  registerErrorHandling(app);

  await app.register(helmet, {
    // These servers return JSON only, so a browser should load nothing at all from them.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });

  if (mode === 'api' && config.APP_ENV !== 'production') {
    await app.register(swagger, {
      openapi: {
        openapi: '3.1.0',
        info: { title: 'SentinelAPI', version: '0.0.0' },
      },
      transform: jsonSchemaTransform,
    });
    app.get('/api/v1/openapi.json', { config: { access: 'public' }, schema: { hide: true } }, () =>
      app.swagger(),
    );
  }

  await app.register(healthRoutes, { checks });
  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;
