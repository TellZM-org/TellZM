import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { buildCombinedTree } from "../services/all-work/tree-builder.service.js";

export default async function allWorkRoute(fastify: FastifyInstance) {
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: {
      projectIds?: string;
      includeProcessTemplates?: string;
      assigneeIds?: string;
      status?: string;
    };
  }>(
    "/workspaces/:workspaceId/all-work",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const filters = {
        projectIds: q.projectIds ? q.projectIds.split(",").filter(Boolean) : undefined,
        includeProcessTemplates: q.includeProcessTemplates !== "false",
        assigneeIds: q.assigneeIds ? q.assigneeIds.split(",").filter(Boolean) : undefined,
        status: q.status ? q.status.split(",").filter(Boolean) : undefined,
      };
      const result = await buildCombinedTree(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        filters,
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
