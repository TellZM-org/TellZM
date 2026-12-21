import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveConnectionByAccessToken } from "../services/oauth.service.js";
import { listAllowedWorkspacesForConnection } from "../services/oauth-workspace-policy.js";
import { mcpMissingBearerWwwAuthenticate } from "../lib/public-urls.js";

// GET /mcp/whoami — used by the n8n credential's Test Connection button to
// confirm the OAuth round-trip succeeded. Returns the **list** of workspaces
// this credential can reach (legacy single-workspace credentials return a
// one-element array), the policy mode, and the granted scopes so the user
// can see exactly what their credential can do.

export default async function mcpWhoamiRoute(fastify: FastifyInstance) {
  fastify.get("/mcp/whoami", async (request: FastifyRequest, reply: FastifyReply) => {
    const authHeader = request.headers["authorization"];
    if (!authHeader || typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
      reply.header("WWW-Authenticate", mcpMissingBearerWwwAuthenticate());
      return reply.status(401).send({ success: false, error: { code: "UNAUTHORIZED", message: "Missing Bearer token" } });
    }
    const token = authHeader.slice(7);
    const connection = await resolveConnectionByAccessToken(fastify.prisma, token);
    if (!connection) {
      reply.header(
        "WWW-Authenticate",
        'Bearer error="invalid_token", error_description="Invalid or expired access token"',
      );
      return reply.status(401).send({ success: false, error: { code: "UNAUTHORIZED", message: "Invalid or expired access token" } });
    }

    const workspaces = await listAllowedWorkspacesForConnection(fastify.prisma, {
      userId: connection.userId,
      workspaceId: connection.workspaceId,
      workspacePolicyMode: connection.workspacePolicyMode,
      workspacePolicyIds: connection.workspacePolicyIds,
    });
    if (workspaces.length === 0) {
      return reply.status(403).send({
        success: false,
        error: { code: "NO_WORKSPACES", message: "This credential has no accessible workspaces." },
      });
    }
    const defaultWorkspace = workspaces.find((w) => w.id === connection.workspaceId) ?? workspaces[0];

    return reply.send({
      success: true,
      data: {
        // Back-compat: a single `workspace` field still set to the default workspace.
        workspace: defaultWorkspace,
        workspaces,
        workspacePolicy: {
          mode: connection.workspacePolicyMode ?? "legacy",
          // For UI hint only — clients should treat `workspaces` as the truth.
          futureWorkspacesAllowed:
            connection.workspacePolicyMode === "exclude" ? true : false,
        },
        grantedScopes: connection.scopes,
        connectionId: connection.id,
        accessTokenExpiresAt: connection.accessTokenExpiresAt.toISOString(),
      },
    });
  });
}
