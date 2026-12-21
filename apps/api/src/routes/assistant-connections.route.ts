import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";

/**
 * User-facing management API for MCP assistant connections.
 *
 * GET    /users/me/assistant-connections        — list the current user's active connections
 * PATCH  /assistant-connections/:id             — update a connection (tool profile; owned by the user)
 * DELETE /assistant-connections/:id             — revoke a specific connection (owned by the user)
 * GET    /assistant-connections/:id/invocations — recent tool calls for one connection
 */
export default async function assistantConnectionsRoute(fastify: FastifyInstance) {
  fastify.get("/users/me/assistant-connections", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }
    const connections = await fastify.prisma.assistantConnection.findMany({
      where: { userId: request.user.id },
      include: {
        oauthClient: { select: { id: true, name: true, vendor: true } },
        workspace: { select: { id: true, name: true, slug: true } },
        _count: { select: { invocations: true } },
      },
      orderBy: [{ revokedAt: "asc" }, { createdAt: "desc" }],
    });
    return reply.send(
      success(
        connections.map((c) => ({
          id: c.id,
          label: c.label,
          scopes: c.scopes,
          createdAt: c.createdAt.toISOString(),
          lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
          revokedAt: c.revokedAt?.toISOString() ?? null,
          accessTokenExpiresAt: c.accessTokenExpiresAt.toISOString(),
          toolProfile: c.toolProfile === "agent" ? "agent" : "full",
          client: c.oauthClient,
          workspace: c.workspace,
          invocationCount: c._count.invocations,
        })),
      ),
    );
  });

  fastify.delete<{ Params: { id: string } }>(
    "/assistant-connections/:id",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const connection = await fastify.prisma.assistantConnection.findUnique({
        where: { id: request.params.id },
        select: { id: true, userId: true, revokedAt: true },
      });
      if (!connection) {
        return reply.status(404).send(error("NOT_FOUND", "Connection not found"));
      }
      if (connection.userId !== request.user.id) {
        return reply
          .status(403)
          .send(error("FORBIDDEN", "You can only revoke your own connections"));
      }
      if (connection.revokedAt) {
        return reply.send(success({ id: connection.id, revokedAt: connection.revokedAt }));
      }
      const updated = await fastify.prisma.assistantConnection.update({
        where: { id: request.params.id },
        data: { revokedAt: new Date() },
        select: { id: true, revokedAt: true },
      });
      return reply.send(success(updated));
    },
  );

  // Feature 077 — switch a connection's MCP listing profile between "agent"
  // (four dispatch tools) and "full" (whole catalogue). Owner-only, mirrors
  // the DELETE handler's checks. Takes effect on the client's next
  // reconnect (FR-013).
  fastify.patch<{
    Params: { id: string };
    Body: { toolProfile?: string };
  }>(
    "/assistant-connections/:id",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const toolProfile = request.body?.toolProfile;
      if (toolProfile !== "agent" && toolProfile !== "full") {
        return reply
          .status(400)
          .send(error("VALIDATION", "toolProfile must be 'agent' or 'full'"));
      }
      const connection = await fastify.prisma.assistantConnection.findUnique({
        where: { id: request.params.id },
        select: { id: true, userId: true },
      });
      if (!connection) {
        return reply.status(404).send(error("NOT_FOUND", "Connection not found"));
      }
      if (connection.userId !== request.user.id) {
        return reply
          .status(403)
          .send(error("FORBIDDEN", "You can only update your own connections"));
      }
      const updated = await fastify.prisma.assistantConnection.update({
        where: { id: request.params.id },
        data: { toolProfile },
        select: { id: true, toolProfile: true },
      });
      return reply.send(success(updated));
    },
  );

  fastify.get<{
    Params: { id: string };
    Querystring: { limit?: string };
  }>(
    "/assistant-connections/:id/invocations",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const connection = await fastify.prisma.assistantConnection.findUnique({
        where: { id: request.params.id },
        select: { id: true, userId: true },
      });
      if (!connection) {
        return reply.status(404).send(error("NOT_FOUND", "Connection not found"));
      }
      if (connection.userId !== request.user.id) {
        return reply
          .status(403)
          .send(error("FORBIDDEN", "You can only view invocations for your own connections"));
      }
      const limit = Math.min(
        Number.parseInt(request.query.limit ?? "50", 10) || 50,
        200,
      );
      const invocations = await fastify.prisma.mCPToolInvocation.findMany({
        where: { connectionId: request.params.id },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: {
          id: true,
          toolName: true,
          paramsSummary: true,
          resultStatus: true,
          errorCode: true,
          durationMs: true,
          createdAt: true,
        },
      });
      return reply.send(
        success(
          invocations.map((i) => ({
            id: i.id,
            toolName: i.toolName,
            paramsSummary: i.paramsSummary,
            resultStatus: i.resultStatus,
            errorCode: i.errorCode,
            durationMs: i.durationMs,
            createdAt: i.createdAt.toISOString(),
          })),
        ),
      );
    },
  );
}
