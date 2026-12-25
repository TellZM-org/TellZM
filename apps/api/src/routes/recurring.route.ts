import type { FastifyInstance } from "fastify";
import { CreateRecurringRuleSchema, UpdateRecurringRuleSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import * as recurringService from "../services/recurring.service.js";

export default async function recurringRoute(fastify: FastifyInstance) {
  // POST /tasks/:taskId/recurring — create recurring rule for a task
  fastify.post<{ Params: { taskId: string } }>(
    "/tasks/:taskId/recurring",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const data = validate(CreateRecurringRuleSchema, request.body);
      const result = await recurringService.createRule(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
        data,
      );
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) {
        const status = result.error === "CONFLICT" ? 409 : result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // PATCH /tasks/:taskId/recurring — update recurring rule
  fastify.patch<{ Params: { taskId: string } }>(
    "/tasks/:taskId/recurring",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const data = validate(UpdateRecurringRuleSchema, request.body);
      const result = await recurringService.updateRule(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
        data,
      );
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /tasks/:taskId/recurring — delete recurring rule
  fastify.delete<{ Params: { taskId: string } }>(
    "/tasks/:taskId/recurring",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const result = await recurringService.deleteRule(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /tasks/:taskId/recurring/pause — pause recurring rule
  fastify.post<{ Params: { taskId: string } }>(
    "/tasks/:taskId/recurring/pause",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const result = await recurringService.pauseRule(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /tasks/:taskId/recurring/resume — resume recurring rule
  fastify.post<{ Params: { taskId: string } }>(
    "/tasks/:taskId/recurring/resume",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const result = await recurringService.resumeRule(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
      );
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/recurring — list all recurring rules in workspace
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/recurring",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const result = await recurringService.listWorkspaceRules(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
      );
      if (isServiceError(result)) {
        return reply.status(403).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
