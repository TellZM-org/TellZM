// Workspace CAPTCHA settings (feature 072), for whoever may change the settings of the workspace.
import type { FastifyInstance } from "fastify";
import { UpdateWorkspaceCaptchaSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { refuseWithoutRight } from "../services/administrators.js";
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
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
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
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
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
