// Admin-only workspace CAPTCHA settings (feature 072).
import type { FastifyInstance } from "fastify";
import { UpdateWorkspaceCaptchaSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isWorkspaceAdmin } from "../services/process/permissions.js";
import {
  getWorkspaceCaptchaSettings,
  updateWorkspaceCaptchaSettings,
} from "../services/base/workspace-captcha.service.js";

export default async function workspaceCaptchaSettingsRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/captcha-settings",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const admin = await isWorkspaceAdmin(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
      );
      if (!admin) {
        return reply.status(403).send(error("FORBIDDEN", "Admin access required"));
      }
      const data = await getWorkspaceCaptchaSettings(fastify.prisma, request.params.workspaceId);
      return reply.send(success(data));
    },
  );

  fastify.put<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/captcha-settings",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const admin = await isWorkspaceAdmin(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
      );
      if (!admin) {
        return reply.status(403).send(error("FORBIDDEN", "Admin access required"));
      }
      const input = validate(UpdateWorkspaceCaptchaSchema, request.body ?? {});
      const result = await updateWorkspaceCaptchaSettings(
        fastify.prisma,
        request.params.workspaceId,
        input,
      );
      if ("error" in result) {
        const status = result.error === "VALIDATION_ERROR" ? 400 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
