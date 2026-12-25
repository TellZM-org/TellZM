import type { FastifyInstance } from "fastify";
import { UpdateProcessGuidanceSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { emitAboutTask } from "../services/task-live.js";
import * as guidanceService from "../services/process/guidance.service.js";

export default async function processGuidanceRoute(fastify: FastifyInstance) {
  // GET /tasks/:taskId/guidance — read the process guidance for a task
  fastify.get<{ Params: { taskId: string } }>(
    "/tasks/:taskId/guidance",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await guidanceService.getTaskGuidance(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PUT /tasks/:taskId/guidance — replace the process guidance for a task
  fastify.put<{ Params: { taskId: string } }>(
    "/tasks/:taskId/guidance",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateProcessGuidanceSchema, request.body);
      const result = await guidanceService.updateTaskGuidance(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
        data,
      );
      if (isServiceError(result)) {
        const status =
          result.error === "FORBIDDEN" ? 403 :
          result.error === "VALIDATION_ERROR" ? 400 :
          404;
        return reply.status(status).send(error(result.error, result.message));
      }
      const { taskId } = request.params;
      await emitAboutTask(fastify.prisma, taskId, "task:updated", { taskId, changes: { processGuidance: result.data.guidance } });
      return reply.send(success({ taskId: result.data.taskId, guidance: result.data.guidance }));
    },
  );
}
