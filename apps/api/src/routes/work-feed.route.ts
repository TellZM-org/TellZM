import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { getWorkFeed } from "../services/work-feed.service.js";

export default async function workFeedRoute(fastify: FastifyInstance) {
  // GET /workspaces/:workspaceId/work-feed
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/work-feed",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const member = await fastify.prisma.workspaceMember.findUnique({
        where: {
          workspaceId_userId: { workspaceId: request.params.workspaceId, userId: request.user.id },
          isActive: true,
          workspace: { deletedAt: null },
        },
      });
      if (!member) return reply.status(403).send(error("FORBIDDEN", "Not a workspace member"));
      const result = await getWorkFeed(fastify.prisma, request.params.workspaceId, request.user.id);
      return reply.send(success(result));
    },
  );
}
