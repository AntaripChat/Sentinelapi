import {
  apiKeyPageSchema,
  createApiKeySchema,
  createdApiKeySchema,
  createProjectSchema,
  environmentSchema,
  idParamsSchema,
  pageQuerySchema,
  projectPageSchema,
  projectSchema,
  updateEnvironmentSchema,
  updateProjectSchema,
  type Permission,
} from '@sentinelapi/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireTenant } from '../../platform/route-access.js';
import type { ProjectsService } from './projects.service.js';

const allow = (permission: Permission) => ({ access: { permission } });
const noContent = { 204: z.undefined() };
const params = idParamsSchema;

export const projectRoutes: FastifyPluginCallbackZod<{ service: ProjectsService }> = (
  app,
  { service },
  done,
) => {
  app.get(
    '/projects',
    {
      config: allow('project:read'),
      schema: { querystring: pageQuerySchema, response: { 200: projectPageSchema } },
    },
    (request) => service.list(requireTenant(request), request.query),
  );
  app.post(
    '/projects',
    {
      config: allow('project:write'),
      schema: { body: createProjectSchema, response: { 201: projectSchema } },
    },
    async (request, reply) =>
      reply.code(201).send(await service.create(requireTenant(request), request.body)),
  );
  app.get(
    '/projects/:id',
    { config: allow('project:read'), schema: { params, response: { 200: projectSchema } } },
    (request) => service.get(requireTenant(request), request.params.id),
  );
  app.patch(
    '/projects/:id',
    {
      config: allow('project:write'),
      schema: { params, body: updateProjectSchema, response: { 200: projectSchema } },
    },
    (request) => service.update(requireTenant(request), request.params.id, request.body),
  );
  app.delete(
    '/projects/:id',
    { config: allow('project:write'), schema: { params, response: noContent } },
    async (request, reply) => {
      await service.remove(requireTenant(request), request.params.id);
      return reply.code(204).send();
    },
  );
  app.patch(
    '/environments/:id',
    {
      config: allow('project:write'),
      schema: { params, body: updateEnvironmentSchema, response: { 200: environmentSchema } },
    },
    (request) => service.updateEnvironment(requireTenant(request), request.params.id, request.body),
  );

  app.get(
    '/environments/:id/api-keys',
    {
      config: allow('project:read'),
      schema: { params, querystring: pageQuerySchema, response: { 200: apiKeyPageSchema } },
    },
    (request) => service.listApiKeys(requireTenant(request), request.params.id, request.query),
  );
  app.post(
    '/environments/:id/api-keys',
    {
      config: allow('api_key:write'),
      schema: { params, body: createApiKeySchema, response: { 201: createdApiKeySchema } },
    },
    async (request, reply) => {
      const context = requireTenant(request);
      const created = await service.createApiKey(context, request.params.id, request.body.name);
      return reply.code(201).header('cache-control', 'no-store').send(created);
    },
  );
  app.delete(
    '/api-keys/:id',
    { config: allow('api_key:write'), schema: { params, response: noContent } },
    async (request, reply) => {
      await service.revokeApiKey(requireTenant(request), request.params.id);
      return reply.code(204).send();
    },
  );
  done();
};
