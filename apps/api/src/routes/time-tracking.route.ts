import type { FastifyInstance } from "fastify";
import { CreateTimeEntrySchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as timeTrackingService from "../services/time-tracking.service.js";

export default async function timeTrackingRoute(fastify: FastifyInstance) {
  // GET /tasks/:taskId/time-entries
  fastify.get<{ Params: { taskId: string } }>(
    "/tasks/:taskId/time-entries",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await timeTrackingService.getTaskTimeEntries(
        fastify.prisma, request.params.taskId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /tasks/:taskId/time-entries
  fastify.post<{ Params: { taskId: string } }>(
    "/tasks/:taskId/time-entries",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateTimeEntrySchema, request.body);
      const result = await timeTrackingService.createTimeEntry(
        fastify.prisma, request.params.taskId, request.user.id, data,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /time-entries/:entryId
  fastify.delete<{ Params: { entryId: string } }>(
    "/time-entries/:entryId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await timeTrackingService.deleteTimeEntry(
        fastify.prisma, request.params.entryId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/time-entries
  fastify.get<{ Params: { workspaceId: string }; Querystring: { startDate?: string; endDate?: string } }>(
    "/workspaces/:workspaceId/time-entries",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const dateRange = request.query.startDate && request.query.endDate
        ? { startDate: request.query.startDate, endDate: request.query.endDate }
        : undefined;

      const result = await timeTrackingService.getUserTimeEntries(
        fastify.prisma, request.user.id, request.params.workspaceId, dateRange,
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
