import {
  idParamsSchema,
  rangeQuerySchema,
  setTargetSchema,
  targetResponseSchema,
  uptimeSchema,
  verifyTargetSchema,
} from '@sentinelapi/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireTenant } from '../../platform/route-access.js';
import type { UptimeService } from './uptime.service.js';

const read = { access: { permission: 'project:read' as const } };
const write = { access: { permission: 'project:write' as const } };
const params = idParamsSchema;
const response = { 200: targetResponseSchema };

export const uptimeRoutes: FastifyPluginCallbackZod<{ service: UptimeService }> = (
  app,
  { service },
  done,
) => {
  app.get('/environments/:id/target', { config: read, schema: { params, response } }, (request) =>
    service.getTarget(requireTenant(request), request.params.id),
  );
  app.put(
    '/environments/:id/target',
    { config: write, schema: { params, body: setTargetSchema, response } },
    (request) => service.setTarget(requireTenant(request), request.params.id, request.body),
  );
  app.delete(
    '/environments/:id/target',
    { config: write, schema: { params, response: { 204: z.undefined() } } },
    async (request, reply) => {
      await service.removeTarget(requireTenant(request), request.params.id);
      return reply.code(204).send();
    },
  );
  app.post(
    '/environments/:id/target/verify',
    { config: write, schema: { params, body: verifyTargetSchema, response } },
    (request) => service.verifyTarget(requireTenant(request), request.params.id, request.body),
  );
  app.get(
    '/environments/:id/uptime',
    {
      config: read,
      schema: { params, querystring: rangeQuerySchema, response: { 200: uptimeSchema } },
    },
    (request) => service.uptime(requireTenant(request), request.params.id, request.query),
  );
  done();
};
