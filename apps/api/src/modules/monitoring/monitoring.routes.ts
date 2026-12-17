import {
  endpointListSchema,
  endpointSchema,
  endpointsQuerySchema,
  eventPageSchema,
  eventsQuerySchema,
  idParamsSchema,
  metricsQuerySchema,
  metricsSchema,
  projectHealthSchema,
  updateEndpointSchema,
  usageSchema,
} from '@sentinelapi/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { requireTenant } from '../../platform/route-access.js';
import type { MonitoringService } from './monitoring.service.js';

const read = { access: { permission: 'project:read' as const } };
const params = idParamsSchema;

export const monitoringRoutes: FastifyPluginCallbackZod<{ service: MonitoringService }> = (
  app,
  { service },
  done,
) => {
  app.get(
    '/projects/:id/metrics',
    {
      config: read,
      schema: { params, querystring: metricsQuerySchema, response: { 200: metricsSchema } },
    },
    (request) => service.metrics(requireTenant(request), request.params.id, request.query),
  );
  app.get(
    '/projects/:id/endpoints',
    {
      config: read,
      schema: { params, querystring: endpointsQuerySchema, response: { 200: endpointListSchema } },
    },
    (request) => service.endpoints(requireTenant(request), request.params.id, request.query),
  );
  app.get(
    '/projects/:id/health',
    { config: read, schema: { params, response: { 200: projectHealthSchema } } },
    (request) => service.health(requireTenant(request), request.params.id),
  );
  app.get(
    '/projects/:id/events',
    {
      config: read,
      schema: { params, querystring: eventsQuerySchema, response: { 200: eventPageSchema } },
    },
    (request) => service.events(requireTenant(request), request.params.id, request.query),
  );
  app.get(
    '/endpoints/:id',
    { config: read, schema: { params, response: { 200: endpointSchema } } },
    (request) => service.endpoint(requireTenant(request), request.params.id),
  );
  app.patch(
    '/endpoints/:id',
    {
      config: { access: { permission: 'project:write' } },
      schema: { params, body: updateEndpointSchema, response: { 200: endpointSchema } },
    },
    (request) =>
      service.updateEndpoint(requireTenant(request), request.params.id, request.body.isSensitive),
  );
  app.get(
    '/organizations/:id/usage',
    {
      config: { access: { permission: 'org:read_admin', organizationFrom: 'path' } },
      schema: { params, response: { 200: usageSchema } },
    },
    (request) => service.usage(requireTenant(request)),
  );
  done();
};
