import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import * as personalWsService from "../services/personal-workspace.service.js";

export default async function personalWorkspaceRoute(fastify: FastifyInstance) {
  // GET /my-workspace — returns the authenticated user's personal workspace,
  // creating it lazily if it doesn't exist yet.
  fastify.get("/my-workspace", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = await personalWsService.getPersonalWorkspace(fastify.prisma, request.user.id);
    return reply.send(success(data));
  });
}
