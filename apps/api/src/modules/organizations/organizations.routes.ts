import {
  acceptInvitationSchema,
  auditLogPageSchema,
  auditLogQuerySchema,
  createInvitationSchema,
  createOrganizationSchema,
  deleteOrganizationSchema,
  idParamsSchema,
  idSchema,
  invitationPageSchema,
  invitationSchema,
  memberPageSchema,
  organizationListSchema,
  organizationSchema,
  pageQuerySchema,
  transferOwnershipSchema,
  updateMemberSchema,
  updateOrganizationSchema,
  type OrgRole,
  type Permission,
} from '@sentinelapi/shared';
import type { UserOrganization } from '@sentinelapi/database/system';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestMeta, requireTenant, requireUser } from '../../platform/route-access.js';
import type { OrganizationsService } from './organizations.service.js';

interface Options {
  service: OrganizationsService;
  listOrganizations(userId: string): Promise<UserOrganization[]>;
}

const signedIn = { access: 'user' as const };
const allow = (permission: Permission) => ({
  access: { permission, organizationFrom: 'path' as const },
});
const noContent = { 204: z.undefined() };
const memberParams = idParamsSchema.extend({ userId: idSchema });
const invitationParams = idParamsSchema.extend({ invitationId: idSchema });

const present = (row: {
  id: string;
  name: string;
  slug: string;
  role: OrgRole;
  createdAt: Date;
}) => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  role: row.role,
  createdAt: row.createdAt.toISOString(),
});

export const organizationRoutes: FastifyPluginCallbackZod<Options> = (app, options, done) => {
  const { service } = options;

  app.get(
    '/organizations',
    { config: signedIn, schema: { response: { 200: organizationListSchema } } },
    async (request) => ({
      data: (await options.listOrganizations(requireUser(request).id)).map(present),
    }),
  );
  app.post(
    '/organizations',
    {
      config: signedIn,
      schema: { body: createOrganizationSchema, response: { 201: organizationSchema } },
    },
    async (request, reply) => {
      const { id } = requireUser(request);
      const created = await service.create(id, request.body.name, requestMeta(request));
      return reply.code(201).send(present(created));
    },
  );
  app.get(
    '/organizations/:id',
    {
      config: allow('project:read'),
      schema: { params: idParamsSchema, response: { 200: organizationSchema } },
    },
    async (request) => present(await service.get(requireTenant(request))),
  );
  app.patch(
    '/organizations/:id',
    {
      config: allow('org:write'),
      schema: {
        params: idParamsSchema,
        body: updateOrganizationSchema,
        response: { 200: organizationSchema },
      },
    },
    async (request) => present(await service.update(requireTenant(request), request.body)),
  );
  app.delete(
    '/organizations/:id',
    {
      config: allow('org:delete'),
      schema: { params: idParamsSchema, body: deleteOrganizationSchema, response: noContent },
    },
    async (request, reply) => {
      await service.remove(requireTenant(request), request.body.confirmName);
      return reply.code(204).send();
    },
  );
  app.post(
    '/organizations/:id/transfer-ownership',
    {
      config: allow('org:delete'),
      schema: { params: idParamsSchema, body: transferOwnershipSchema, response: noContent },
    },
    async (request, reply) => {
      const { userId, password } = request.body;
      await service.transferOwnership(requireTenant(request), userId, password);
      return reply.code(204).send();
    },
  );

  app.get(
    '/organizations/:id/members',
    {
      config: allow('project:read'),
      schema: {
        params: idParamsSchema,
        querystring: pageQuerySchema,
        response: { 200: memberPageSchema },
      },
    },
    (request) => service.listMembers(requireTenant(request), request.query),
  );
  app.patch(
    '/organizations/:id/members/:userId',
    {
      config: allow('member:write'),
      schema: { params: memberParams, body: updateMemberSchema, response: noContent },
    },
    async (request, reply) => {
      await service.changeRole(requireTenant(request), request.params.userId, request.body.role);
      return reply.code(204).send();
    },
  );
  app.delete(
    '/organizations/:id/members/:userId',
    {
      // Everyone may leave, so the service decides who may remove others.
      config: allow('project:read'),
      schema: { params: memberParams, response: noContent },
    },
    async (request, reply) => {
      await service.removeMember(requireTenant(request), request.params.userId);
      return reply.code(204).send();
    },
  );

  app.get(
    '/organizations/:id/invitations',
    {
      config: allow('member:write'),
      schema: {
        params: idParamsSchema,
        querystring: pageQuerySchema,
        response: { 200: invitationPageSchema },
      },
    },
    (request) => service.listInvitations(requireTenant(request), request.query),
  );
  app.post(
    '/organizations/:id/invitations',
    {
      config: allow('member:write'),
      schema: {
        params: idParamsSchema,
        body: createInvitationSchema,
        response: { 201: invitationSchema },
      },
    },
    async (request, reply) => {
      const { email, role } = request.body;
      return reply.code(201).send(await service.invite(requireTenant(request), email, role));
    },
  );
  app.delete(
    '/organizations/:id/invitations/:invitationId',
    {
      config: allow('member:write'),
      schema: { params: invitationParams, response: noContent },
    },
    async (request, reply) => {
      await service.revokeInvitation(requireTenant(request), request.params.invitationId);
      return reply.code(204).send();
    },
  );
  app.post(
    '/invitations/accept',
    {
      config: signedIn,
      schema: { body: acceptInvitationSchema, response: { 200: organizationSchema } },
    },
    async (request) => {
      const { id } = requireUser(request);
      return present(await service.acceptInvitation(id, request.body.token, requestMeta(request)));
    },
  );

  app.get(
    '/organizations/:id/audit-logs',
    {
      config: allow('org:read_admin'),
      schema: {
        params: idParamsSchema,
        querystring: auditLogQuerySchema,
        response: { 200: auditLogPageSchema },
      },
    },
    (request) => service.listAuditLogs(requireTenant(request), request.query),
  );
  done();
};
