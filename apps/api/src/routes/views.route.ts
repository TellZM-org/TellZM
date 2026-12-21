import type { FastifyInstance } from "fastify";
import { SaveColumnsSchema, SaveBoardDefaultsSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as viewConfigService from "../services/view-config.service.js";

export default async function viewsRoute(fastify: FastifyInstance) {
  // GET /views/:viewId/columns
  fastify.get<{ Params: { viewId: string } }>(
    "/views/:viewId/columns",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await viewConfigService.getColumns(fastify.prisma, request.params.viewId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PUT /views/:viewId/columns — save user-specific column preferences
  fastify.put<{ Params: { viewId: string } }>(
    "/views/:viewId/columns",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(SaveColumnsSchema, request.body);
      const result = await viewConfigService.saveUserColumns(fastify.prisma, request.params.viewId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PUT /views/:viewId/columns/default — save default columns for all users (admin/owner only)
  fastify.put<{ Params: { viewId: string } }>(
    "/views/:viewId/columns/default",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(SaveColumnsSchema, request.body);
      const result = await viewConfigService.saveDefaultColumns(fastify.prisma, request.params.viewId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/board-defaults
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/board-defaults",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await viewConfigService.getBoardDefaults(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PUT /workspaces/:workspaceId/board-defaults — save board defaults (admin/owner only)
  fastify.put<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/board-defaults",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(SaveBoardDefaultsSchema, request.body);
      const result = await viewConfigService.saveBoardDefaults(fastify.prisma, request.params.workspaceId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
