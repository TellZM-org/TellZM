import type { FastifyInstance } from "fastify";
import { TaskListFiltersSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as dashboardService from "../services/dashboard.service.js";

export default async function dashboardRoute(fastify: FastifyInstance) {
  // GET /dashboard — aggregated dashboard summary (optional ?workspaceId= to scope)
  fastify.get<{ Querystring: { workspaceId?: string } }>("/dashboard", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }
    const result = await dashboardService.getDashboardSummary(
      fastify.prisma,
      request.user.id,
      request.query.workspaceId,
    );
    if (isServiceError(result)) {
      return reply.status(500).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // GET /dashboard/tasks — filtered cross-workspace task list
  fastify.get("/dashboard/tasks", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }
    const filters = validate(TaskListFiltersSchema, request.query);
    const result = await dashboardService.getTaskList(
      fastify.prisma,
      request.user.id,
      filters,
    );
    if (isServiceError(result)) {
      return reply.status(500).send(error(result.error, result.message));
    }
    return reply.send(success(result.data.tasks, { page: result.data.meta.page, pageSize: result.data.meta.limit, total: result.data.meta.total }));
  });
}
