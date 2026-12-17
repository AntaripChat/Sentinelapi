import {
  channelListSchema,
  channelSchema,
  createChannelSchema,
  idParamsSchema,
  markReadSchema,
  notificationPageSchema,
  pageQuerySchema,
  preferencesSchema,
  updateChannelSchema,
} from '@sentinelapi/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireTenant } from '../../platform/route-access.js';
import type { NotificationsService } from './notifications.service.js';

const read = { access: { permission: 'project:read' as const } };
const write = { access: { permission: 'channel:write' as const } };
const params = idParamsSchema;
const noContent = { 204: z.undefined() };

export const notificationRoutes: FastifyPluginCallbackZod<{ service: NotificationsService }> = (
  app,
  { service },
  done,
) => {
  app.get(
    '/notification-channels',
    { config: read, schema: { response: { 200: channelListSchema } } },
    (request) => service.listChannels(requireTenant(request)),
  );
  app.post(
    '/notification-channels',
    { config: write, schema: { body: createChannelSchema, response: { 201: channelSchema } } },
    async (request, reply) =>
      reply.code(201).send(await service.createChannel(requireTenant(request), request.body)),
  );
  app.patch(
    '/notification-channels/:id',
    {
      config: write,
      schema: { params, body: updateChannelSchema, response: { 200: channelSchema } },
    },
    (request) => service.updateChannel(requireTenant(request), request.params.id, request.body),
  );
  app.delete(
    '/notification-channels/:id',
    { config: write, schema: { params, response: noContent } },
    async (request, reply) => {
      await service.removeChannel(requireTenant(request), request.params.id);
      return reply.code(204).send();
    },
  );
  app.post(
    '/notification-channels/:id/test',
    { config: write, schema: { params, response: noContent } },
    async (request, reply) => {
      await service.testChannel(requireTenant(request), request.params.id);
      return reply.code(204).send();
    },
  );

  // Everything below concerns only the person asking, so every role may use it.
  app.get(
    '/notifications',
    {
      config: read,
      schema: { querystring: pageQuerySchema, response: { 200: notificationPageSchema } },
    },
    (request) => service.list(requireTenant(request), request.query),
  );
  app.post(
    '/notifications/mark-read',
    { config: read, schema: { body: markReadSchema, response: noContent } },
    async (request, reply) => {
      await service.markRead(requireTenant(request), request.body.ids);
      return reply.code(204).send();
    },
  );
  app.get(
    '/me/notification-preferences',
    { config: read, schema: { response: { 200: preferencesSchema } } },
    (request) => service.getPreferences(requireTenant(request)),
  );
  app.put(
    '/me/notification-preferences',
    { config: read, schema: { body: preferencesSchema, response: { 200: preferencesSchema } } },
    (request) => service.setPreferences(requireTenant(request), request.body.data),
  );
  done();
};
