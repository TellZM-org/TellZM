import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { requireCapability } from "../lib/require-capability.js";
import { restoreEntity } from "../services/soft-delete.service.js";
import * as deletedItemsService from "../services/deleted-items.service.js";
import { emitAboutPage } from "../services/page/page-live.js";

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

      // The other kinds announce themselves in restoreEntity.
      if (entityType === "Page") await emitAboutPage(fastify.prisma, request.params.id, "page:restored");

      return reply.send(success(result.data));
    },
  );
}
