import {
  alertDetailSchema,
  alertPageSchema,
  alertRuleListSchema,
  alertRuleSchema,
  alertRulesQuerySchema,
  alertSchema,
  alertsQuerySchema,
  createAlertRuleSchema,
  idParamsSchema,
  updateAlertRuleSchema,
  updateAlertSchema,
} from '@sentinelapi/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireTenant } from '../../platform/route-access.js';
import type { AlertsService } from './alerts.service.js';

const read = { access: { permission: 'project:read' as const } };
const write = { access: { permission: 'alert_rule:write' as const } };
const params = idParamsSchema;

export const alertRoutes: FastifyPluginCallbackZod<{ service: AlertsService }> = (
  app,
  { service },
  done,
) => {
  app.get(
    '/alerts',
    {
      config: read,
      schema: { querystring: alertsQuerySchema, response: { 200: alertPageSchema } },
    },
    (request) => service.list(requireTenant(request), request.query),
  );
  app.get(
    '/alerts/:id',
    { config: read, schema: { params, response: { 200: alertDetailSchema } } },
    (request) => service.get(requireTenant(request), request.params.id),
  );
  app.patch(
    '/alerts/:id',
    {
      config: { access: { permission: 'alert:ack' } },
      schema: { params, body: updateAlertSchema, response: { 200: alertSchema } },
    },
    (request) =>
      service.updateStatus(requireTenant(request), request.params.id, request.body.status),
  );
  app.get(
    '/alert-rules',
    {
      config: read,
      schema: { querystring: alertRulesQuerySchema, response: { 200: alertRuleListSchema } },
    },
    (request) => service.listRules(requireTenant(request), request.query.projectId),
  );
  app.post(
    '/alert-rules',
    { config: write, schema: { body: createAlertRuleSchema, response: { 201: alertRuleSchema } } },
    async (request, reply) =>
      reply.code(201).send(await service.createRule(requireTenant(request), request.body)),
  );
  app.patch(
    '/alert-rules/:id',
    {
      config: write,
      schema: { params, body: updateAlertRuleSchema, response: { 200: alertRuleSchema } },
    },
    (request) => service.updateRule(requireTenant(request), request.params.id, request.body),
  );
  app.delete(
    '/alert-rules/:id',
    { config: write, schema: { params, response: { 204: z.undefined() } } },
    async (request, reply) => {
      await service.removeRule(requireTenant(request), request.params.id);
      return reply.code(204).send();
    },
  );
  done();
};
