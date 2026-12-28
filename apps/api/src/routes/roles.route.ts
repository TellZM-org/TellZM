import type { FastifyInstance } from "fastify";
import {
  AssignMemberRoleSchema,
  ConfirmAccessLossSchema,
  CreateRoleSchema,
  SEAT_CHARGE_CONFIRMATION_REQUIRED,
  UpdateRoleSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isPlanError, isServiceError, sendPlanError } from "../lib/service-result.js";
import { isAccessLoss } from "../services/project-access/index.js";
import { requireCapability } from "../lib/require-capability.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as roleService from "../services/role.service.js";

export default async function rolesRoute(fastify: FastifyInstance) {
  // ─── LIST ROLES ───────────────────────────────────────────

  // Tenancy + right guard (spec 078 T057): role maps are readable only by
  // members holding view_members (contract §2a); a stranger gets the same
  // 404 as a missing workspace.
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/roles",
    {
      preHandler: workspaceGuard({
        resolvers: {},
        rights: { "GET /workspaces/:workspaceId/roles": { capability: "view_members" } },
      }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await roleService.listRoles(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── CREATE ROLE ──────────────────────────────────────────

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/roles",
    { preHandler: [requireCapability("manage_roles")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateRoleSchema, request.body);
      const result = await roleService.createRole(fastify.prisma, request.params.workspaceId, data, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "CONFLICT" ? 409 : result.error === "LIMIT_REACHED" ? 422 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── GET SINGLE ROLE ──────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string; roleId: string } }>(
    "/workspaces/:workspaceId/roles/:roleId",
    {
      // The role decides the owning workspace; a :workspaceId that disagrees
      // with it 404s, so a member cannot read another workspace's role by id.
      preHandler: workspaceGuard({
        resolvers: { roleId: roleService.resolveWorkspaceRole },
        rights: { "GET /workspaces/:workspaceId/roles/:roleId": { capability: "view_members" } },
      }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await roleService.getRole(fastify.prisma, request.params.roleId, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(404).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── UPDATE ROLE ──────────────────────────────────────────

  fastify.patch<{ Params: { workspaceId: string; roleId: string } }>(
    "/workspaces/:workspaceId/roles/:roleId",
    { preHandler: [requireCapability("manage_roles")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateRoleSchema, request.body);
      const { confirmAccessLoss } = validate(ConfirmAccessLossSchema, request.body);
      const { roleId, workspaceId } = request.params;
      const result = await roleService.updateRole(fastify.prisma, roleId, workspaceId, data, request.user.id, confirmAccessLoss);
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : result.error === "CONFLICT" ? 409 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── DELETE ROLE ──────────────────────────────────────────

  fastify.delete<{ Params: { workspaceId: string; roleId: string } }>(
    "/workspaces/:workspaceId/roles/:roleId",
    { preHandler: [requireCapability("manage_roles")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { confirmAccessLoss } = validate(ConfirmAccessLossSchema, request.query);
      const { roleId, workspaceId } = request.params;
      const result = await roleService.deleteRole(fastify.prisma, roleId, workspaceId, request.user.id, confirmAccessLoss);
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── ASSIGN ROLE TO MEMBER ─────────────────────────────────

  fastify.patch<{ Params: { workspaceId: string; memberId: string } }>(
    "/workspaces/:workspaceId/members/:memberId/role",
    { preHandler: [requireCapability("manage_members")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { roleId, confirmSeatCharge } = validate(AssignMemberRoleSchema, request.body);
      const { confirmAccessLoss } = validate(ConfirmAccessLossSchema, request.body);
      const result = await roleService.assignRoleToMember(
        fastify.prisma,
        request.params.memberId,
        roleId,
        request.params.workspaceId,
        request.user.id,
        { confirmAccessLoss, confirmSeatCharge },
      );
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) {
        // A guest who becomes a member can add a paid seat; the details name its cost.
        const details = "details" in result ? result.details : undefined;
        const status =
          result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : result.error === "CONFLICT" || result.error === SEAT_CHARGE_CONFIRMATION_REQUIRED ? 409 : 400;
        return reply.status(status).send(error(result.error, result.message, details));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── ASSIGN ROLE TO TEAM ───────────────────────────────────

  fastify.patch<{ Params: { workspaceId: string; teamId: string } }>(
    "/workspaces/:workspaceId/teams/:teamId/role",
    { preHandler: [requireCapability("manage_teams")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { roleId: string | null };
      if (body?.roleId === undefined) return reply.status(400).send(error("BAD_REQUEST", "roleId is required (string or null)"));
      const result = await roleService.assignRoleToTeam(
        fastify.prisma,
        request.params.teamId,
        body.roleId,
        request.params.workspaceId,
        request.user.id,
        validate(ConfirmAccessLossSchema, request.body).confirmAccessLoss,
      );
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── PERMISSION AUDIT LOG ────────────────────────────────

  fastify.get<{
    Params: { workspaceId: string };
    Querystring: {
      actorId?: string;
      action?: string;
      from?: string;
      to?: string;
      limit?: string;
      offset?: string;
    };
  }>(
    "/workspaces/:workspaceId/permission-audit",
    { preHandler: [requireCapability("view_audit_log")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { actorId, action, from, to, limit, offset } = request.query;
      const result = await roleService.getPermissionAuditLog(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        {
          actorId,
          action,
          from,
          to,
          limit: limit ? parseInt(limit, 10) : undefined,
          offset: offset ? parseInt(offset, 10) : undefined,
        },
      );
      return reply.send(success(result.data, result.meta));
    },
  );

  // ─── MY CAPABILITIES ─────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/my-capabilities",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await roleService.getMyCapabilities(fastify.prisma, request.user.id, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
