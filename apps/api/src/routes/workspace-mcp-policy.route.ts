// Admin-only endpoints for the workspace-level MCP master switch
// (Workspace.mcpEnabled). Per-role `use_mcp_tools` is read-only here and
// continues to be edited through the existing role editor.
//
// Both endpoints are gated by `access_settings` — the same capability that
// guards every other workspace-settings page.
import type { FastifyInstance } from "fastify";
import { UpdateWorkspaceMcpPolicySchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { requireCapability } from "../lib/require-capability.js";
import * as policyService from "../services/workspace-mcp-policy.service.js";

export default async function workspaceMcpPolicyRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/mcp-policy",
    { preHandler: [requireCapability("access_settings")] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const result = await policyService.getPolicy(
        fastify.prisma,
        request.params.workspaceId,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/mcp-policy",
    { preHandler: [requireCapability("access_settings")] },
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const data = validate(UpdateWorkspaceMcpPolicySchema, request.body);
      const result = await policyService.updatePolicy(
        fastify.prisma,
        request.params.workspaceId,
        data,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
