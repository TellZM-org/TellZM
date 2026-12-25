import type { FastifyInstance } from "fastify";
import { CreateTagSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as tagService from "../services/tag.service.js";

export default async function tagsRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId/tags", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await tagService.listTags(fastify.prisma, request.params.workspaceId, request.user.id);
    if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId/tags", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateTagSchema, request.body);
    const result = await tagService.createTag(fastify.prisma, request.params.workspaceId, request.user.id, data);
    if (isServiceError(result)) {
      const status = result.error === "CONFLICT" ? 409 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  fastify.delete<{ Params: { tagId: string } }>("/tags/:tagId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await tagService.deleteTag(fastify.prisma, request.params.tagId, request.user.id);
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // Tenancy + right guard on the attach route (spec 078 T057): the task
  // decides the owning workspace, and the :tagId in the URL must belong to
  // that same workspace. Members other than guests may attach (contract §2a
  // "tags" row — no capability key): the service says so, after it asked
  // whether the task is open, because a 403 here would tell a guest that a
  // closed task exists (spec 086). It also rejects a foreign tag for non-route
  // callers.
  fastify.post<{ Params: { taskId: string; tagId: string } }>(
    "/tasks/:taskId/tags/:tagId",
    {
      preHandler: workspaceGuard({
        resolvers: { taskId: tagService.resolveTask },
        belongs: tagService.tagBelongsToTaskWorkspace,
      }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await tagService.addTagToTask(fastify.prisma, request.params.taskId, request.params.tagId, request.user.id);
      // The words of the guard above: a closed task must answer like a missing one (spec 086).
      if (isServiceError(result) && result.error === "NOT_FOUND") return reply.status(404).send(error("NOT_FOUND", "Not found"));
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.delete<{ Params: { taskId: string; tagId: string } }>("/tasks/:taskId/tags/:tagId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await tagService.removeTagFromTask(fastify.prisma, request.params.taskId, request.params.tagId, request.user.id);
    if (isServiceError(result)) return reply.status(result.error === "NOT_FOUND" ? 404 : 403).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });
}
