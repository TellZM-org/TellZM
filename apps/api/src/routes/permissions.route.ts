import type { FastifyInstance } from "fastify";
import type { PermissionResourceType } from "@axon/shared-types";
import { ConfirmAccessLossSchema, GrantPermissionSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { isAccessLoss } from "../services/project-access/index.js";
import * as permissionService from "../services/permission.service.js";

export default async function permissionsRoute(fastify: FastifyInstance) {
  // ─── List Permissions ─────────────────────────────────────────

  // GET /workspaces/:workspaceId/permissions
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { subjectType?: string; resourceType?: string };
  }>(
    "/workspaces/:workspaceId/permissions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const filters: Record<string, string> = {};
      if (request.query.subjectType) filters["subjectType"] = request.query.subjectType;
      if (request.query.resourceType) filters["resourceType"] = request.query.resourceType;
      const result = await permissionService.listPermissions(
        fastify.prisma, request.params.workspaceId, request.user.id,
        Object.keys(filters).length > 0 ? filters as Record<string, string> : undefined,
      );
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Grant Permission ─────────────────────────────────────────

  // POST /workspaces/:workspaceId/permissions
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/permissions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(GrantPermissionSchema, request.body);
      const result = await permissionService.grantPermission(
        fastify.prisma, request.params.workspaceId, request.user.id, data,
        validate(ConfirmAccessLossSchema, request.body).confirmAccessLoss,
      );
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isServiceError(result)) {
        // NOT_FOUND: the subject/resource ids in the body named a row outside
        // this workspace (review R3 F1) — the same 404 a missing id gets.
        const status = result.error === "FORBIDDEN" ? 403 : result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── Revoke Permission ────────────────────────────────────────

  // DELETE /workspaces/:workspaceId/permissions/:permissionId
  fastify.delete<{ Params: { workspaceId: string; permissionId: string } }>(
    "/workspaces/:workspaceId/permissions/:permissionId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await permissionService.revokePermission(
        fastify.prisma, request.params.workspaceId, request.params.permissionId, request.user.id,
        validate(ConfirmAccessLossSchema, request.query).confirmAccessLoss,
      );
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Effective Permissions ────────────────────────────────────

  // GET /workspaces/:workspaceId/permissions/effective/:userId
  fastify.get<{ Params: { workspaceId: string; userId: string } }>(
    "/workspaces/:workspaceId/permissions/effective/:userId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await permissionService.getEffectivePermissions(
        fastify.prisma, request.params.workspaceId, request.params.userId, request.user.id,
      );
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Audit Log ────────────────────────────────────────────────

  // GET /workspaces/:workspaceId/permissions/audit
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { subjectId?: string; resourceType?: string; page?: string; limit?: string };
  }>(
    "/workspaces/:workspaceId/permissions/audit",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const filters: {
        subjectId?: string;
        resourceType?: PermissionResourceType;
        page?: number;
        limit?: number;
      } = {};
      if (request.query.subjectId) filters.subjectId = request.query.subjectId;
      if (request.query.resourceType) filters.resourceType = request.query.resourceType as PermissionResourceType;
      if (request.query.page) filters.page = parseInt(request.query.page, 10);
      if (request.query.limit) filters.limit = parseInt(request.query.limit, 10);
      const result = await permissionService.listAuditLog(
        fastify.prisma, request.params.workspaceId, request.user.id,
        Object.keys(filters).length > 0 ? filters : undefined,
      );
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data.items, result.data.meta));
    },
  );
}
