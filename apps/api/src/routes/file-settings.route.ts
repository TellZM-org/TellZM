import type { FastifyInstance } from "fastify";
import { WorkspaceFileSettingsPutBodySchema } from "@axon/shared-types";
import {
  getSettings,
  upsertSettings,
  deleteSettings,
} from "../services/file-settings.service.js";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";

function isServiceError(r: unknown): r is { error: string; message: string } {
  return Boolean(r) && typeof r === "object" && "error" in (r as object);
}

export default async function fileSettingsRoute(fastify: FastifyInstance) {
  // GET /workspaces/:workspaceId/file-settings — admin only
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/file-settings",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await getSettings(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) {
        return reply.status(403).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PUT /workspaces/:workspaceId/file-settings — upsert
  fastify.put<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId/file-settings", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = validate(WorkspaceFileSettingsPutBodySchema, request.body ?? {});
    const result = await upsertSettings(fastify.prisma, request.params.workspaceId, request.user.id, body);
    if (isServiceError(result)) {
      return reply.status(result.error === "FORBIDDEN" ? 403 : 400).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // DELETE /workspaces/:workspaceId/file-settings — clears the config
  fastify.delete<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/file-settings",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await deleteSettings(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) {
        return reply.status(403).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
