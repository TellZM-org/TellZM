import type { FastifyInstance } from "fastify";
import { error, success } from "../lib/response.js";
import { optionalServiceNeeds } from "../lib/optional-services.js";

export default async function optionalServicesRoute(fastify: FastifyInstance) {
  // For each service the settings that are missing, or null when it works.
  fastify.get("/optional-services", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    return reply.send(success(optionalServiceNeeds()));
  });
}
