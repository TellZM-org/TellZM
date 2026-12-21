import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import * as usageService from "../services/workflow/usage.service.js";

// Workflow usage for the builder header (spec 080, R11, contracts/api.md "Pickers and usage").
// The viewer rule is the workflow list's: an active member who is not a guest. The service refuses
// a non-member and a guest with 403; the counts are the only thing it returns.

export default async function workflowUsageRoute(fastify: FastifyInstance) {
  // GET /workspaces/:workspaceId/workflow-usage — viewer
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/workflow-usage",
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await usageService.getWorkflowUsage(fastify.prisma, request.params.workspaceId, request.user.id);
      if ("error" in result) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
