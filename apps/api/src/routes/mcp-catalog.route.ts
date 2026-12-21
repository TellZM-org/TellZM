import type { FastifyInstance } from "fastify";
import { buildCatalog } from "../services/mcp/catalog.service.js";

// GET /mcp/catalog — public read endpoint. The catalog doesn't depend on
// caller identity, so we don't enforce auth here. Used by:
//   - The n8n package's `Raw API → list available actions` op
//   - Docs rendering (docs.tellzm.com/n8n)

export default async function mcpCatalogRoute(fastify: FastifyInstance) {
  fastify.get("/mcp/catalog", async (_request, reply) => {
    const catalog = buildCatalog();
    return reply.send({ success: true, data: catalog });
  });
}
