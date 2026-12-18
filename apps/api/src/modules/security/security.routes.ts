import {
  apiSpecListSchema,
  apiSpecSchema,
  createScanSchema,
  findingDetailSchema,
  findingListSchema,
  findingsQuerySchema,
  idParamsSchema,
  scanListSchema,
  scanSchema,
  scansQuerySchema,
  securityScoreSchema,
  updateFindingSchema,
  uploadSpecSchema,
} from '@sentinelapi/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { requireTenant } from '../../platform/route-access.js';
import type { SecurityService } from './security.service.js';

const read = { access: { permission: 'project:read' as const } };
const scan = { access: { permission: 'scan:run' as const } };
const params = idParamsSchema;

export const securityRoutes: FastifyPluginCallbackZod<{ service: SecurityService }> = (
  app,
  { service },
  done,
) => {
  app.get(
    '/projects/:id/security-scans',
    {
      config: read,
      schema: { params, querystring: scansQuerySchema, response: { 200: scanListSchema } },
    },
    (request) =>
      service.listScans(requireTenant(request), request.params.id, request.query.environmentId),
  );
  app.post(
    '/projects/:id/security-scans',
    { config: scan, schema: { params, body: createScanSchema, response: { 202: scanSchema } } },
    async (request, reply) =>
      reply
        .code(202)
        .send(await service.startScan(requireTenant(request), request.params.id, request.body)),
  );
  app.get(
    '/security-scans/:id',
    { config: read, schema: { params, response: { 200: scanSchema } } },
    (request) => service.getScan(requireTenant(request), request.params.id),
  );
  app.get(
    '/projects/:id/findings',
    {
      config: read,
      schema: { params, querystring: findingsQuerySchema, response: { 200: findingListSchema } },
    },
    (request) => service.listFindings(requireTenant(request), request.params.id, request.query),
  );
  app.get(
    '/security/findings/:id',
    { config: read, schema: { params, response: { 200: findingDetailSchema } } },
    (request) => service.getFinding(requireTenant(request), request.params.id),
  );
  app.patch(
    '/security/findings/:id',
    {
      config: { access: { permission: 'finding:update' } },
      schema: { params, body: updateFindingSchema, response: { 200: findingDetailSchema } },
    },
    (request) => service.updateFinding(requireTenant(request), request.params.id, request.body),
  );
  app.get(
    '/projects/:id/security-score',
    {
      config: read,
      schema: { params, querystring: scansQuerySchema, response: { 200: securityScoreSchema } },
    },
    (request) =>
      service.score(requireTenant(request), request.params.id, request.query.environmentId),
  );
  app.get(
    '/environments/:id/api-specs',
    { config: read, schema: { params, response: { 200: apiSpecListSchema } } },
    (request) => service.listSpecs(requireTenant(request), request.params.id),
  );
  app.post(
    '/environments/:id/api-specs',
    {
      config: scan,
      bodyLimit: 2_500_000,
      schema: { params, body: uploadSpecSchema, response: { 201: apiSpecSchema } },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await service.uploadSpec(requireTenant(request), request.params.id, request.body.content),
        ),
  );
  done();
};
