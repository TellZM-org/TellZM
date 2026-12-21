import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { ensurePersonalWorkspace } from "../services/personal-workspace.service.js";
import { getGtdTable } from "../services/gtd.service.js";

export default async function gtdRoute(fastify: FastifyInstance) {
  // GET /my-gtd — returns the GTD table info for the authenticated user's
  // personal workspace, auto-creating both workspace and table if missing.
  fastify.get("/my-gtd", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const ws = await ensurePersonalWorkspace(fastify.prisma, request.user.id);
    if (!ws) return reply.status(404).send(error("NOT_FOUND", "GTD not available for demo accounts"));
    const data = await getGtdTable(fastify.prisma, request.user.id, ws.id);
    return reply.send(success(data));
  });
}
