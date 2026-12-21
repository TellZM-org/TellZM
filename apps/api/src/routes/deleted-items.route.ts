import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { requireCapability } from "../lib/require-capability.js";
import { restoreEntity } from "../services/soft-delete.service.js";
import * as deletedItemsService from "../services/deleted-items.service.js";

export default async function deletedItemsRoute(fastify: FastifyInstance) {
  // GET /deleted-items — personal "My Deleted Items"
  fastify.get<{ Querystring: { type?: string; search?: string; limit?: string; offset?: string } }>(
    "/deleted-items",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await deletedItemsService.listMyDeletedItems(fastify.prisma, request.user.id, {
        type: q.type,
        search: q.search,
        limit: q.limit ? Number(q.limit) : undefined,
        offset: q.offset ? Number(q.offset) : undefined,
      });
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/deleted-items — admin "Recently Deleted"
  fastify.get<{ Params: { workspaceId: string }; Querystring: { type?: string; search?: string; limit?: string; offset?: string } }>(
    "/workspaces/:workspaceId/deleted-items",
    { preHandler: requireCapability("manage_deleted_items") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await deletedItemsService.listWorkspaceDeletedItems(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        { type: q.type, search: q.search, limit: q.limit ? Number(q.limit) : undefined, offset: q.offset ? Number(q.offset) : undefined },
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /deleted-items/:id/restore
  fastify.post<{ Params: { id: string }; Body?: { entityType?: string } }>(
    "/deleted-items/:id/restore",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = (request.body ?? {}) as { entityType?: string };
      const entityType = body.entityType;
      if (!entityType) return reply.status(400).send(error("VALIDATION_ERROR", "entityType is required in the body"));

      const validTypes = ["Task", "Project", "Section", "Comment", "ChecklistItem", "Attachment", "Routine", "RoutineTask", "Report", "ReportWidget", "Page"];
      if (!validTypes.includes(entityType)) {
        return reply.status(400).send(error("VALIDATION_ERROR", `Invalid entityType. Must be one of: ${validTypes.join(", ")}`));
      }

      const result =
        entityType === "Page"
          ? await deletedItemsService.restoreDeletedPage(fastify.prisma, request.params.id, request.user.id)
          : await restoreEntity(
              fastify.prisma,
              entityType as "Task",
              request.params.id,
              request.user.id,
            );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }

      // Emit socket event so other clients can refresh
      const workspaceId = await getWorkspaceIdFromRestore(fastify.prisma, entityType, request.params.id);
      if (workspaceId) {
        fastify.socketService?.emitToWorkspace(workspaceId, "item:restored", {
          entityType,
          entityId: request.params.id,
        });
      }

      return reply.send(success(result.data));
    },
  );
}

async function getWorkspaceIdFromRestore(prisma: import("@prisma/client").PrismaClient, entityType: string, entityId: string): Promise<string | null> {
  try {
    if (entityType === "Task") {
      const t = await prisma.task.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return t?.workspaceId ?? null;
    }
    if (entityType === "Project") {
      const p = await prisma.project.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return p?.workspaceId ?? null;
    }
    if (entityType === "Routine") {
      const r = await prisma.routine.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return r?.workspaceId ?? null;
    }
    if (entityType === "Report") {
      const rp = await prisma.report.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return rp?.workspaceId ?? null;
    }
    if (entityType === "Page") {
      const pg = await prisma.page.findUnique({ where: { id: entityId }, select: { workspaceId: true } });
      return pg?.workspaceId ?? null;
    }
  } catch { /* ignore */ }
  return null;
}
