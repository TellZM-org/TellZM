/** Routes of hidden features answer 404 on a self-hosted installation, before the sign-in is checked. */
import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { error } from "../lib/response.js";
import { isHiddenRoute } from "./hidden-features.js";
import { isOwnInstallation } from "../services/installation.service.js";

export default fp(async function hiddenRoutesPlugin(fastify: FastifyInstance) {
  fastify.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!isOwnInstallation() || !isHiddenRoute(request.method, request.routeOptions.url)) return;
    return reply.status(404).send(error("NOT_FOUND", "Not found"));
  });
});
