import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import * as myWorkService from "../services/my-work.service.js";

export default async function myWorkRoute(fastify: FastifyInstance) {
  // GET /my-work — cross-workspace aggregation of tasks, projects, routines
  fastify.get<{
    Querystring: {
      type?: string;
      workspaceId?: string;
      status?: string;
      priority?: string;
      dueDateFrom?: string;
      dueDateTo?: string;
      sort?: string;
      limit?: string;
      offset?: string;
    };
  }>("/my-work", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }
    const q = request.query;
    const result = await myWorkService.getMyWork(fastify.prisma, request.user.id, {
      type: (q.type as "tasks" | "projects" | "routines" | "gtd" | "formProcessInstances" | "all") ?? "all",
      workspaceId: q.workspaceId,
      status: q.status,
      priority: q.priority,
      dueDateFrom: q.dueDateFrom,
      dueDateTo: q.dueDateTo,
      sort: (q.sort as "dueDate" | "updatedAt" | "createdAt") ?? "dueDate",
      limit: q.limit ? parseInt(q.limit, 10) : 50,
      offset: q.offset ? parseInt(q.offset, 10) : 0,
    });
    if (isServiceError(result)) {
      return reply.status(403).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // GET /my-work/dashboard — personal dashboard with upcoming tasks, activity, stats
  fastify.get("/my-work/dashboard", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }
    const result = await myWorkService.getMyDashboard(fastify.prisma, request.user.id);
    if (isServiceError(result)) {
      return reply.status(500).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });
}
