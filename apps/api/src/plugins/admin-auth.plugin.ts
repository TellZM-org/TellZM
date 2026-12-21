import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import fp from "fastify-plugin";

async function adminAuthPlugin(fastify: FastifyInstance) {
  fastify.decorate(
    "requireAdmin",
    async function (request: FastifyRequest, reply: FastifyReply) {
      if (!request.user) {
        return reply.status(401).send({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Not authenticated" },
        });
      }

      // Machine tokens (OAuth access tokens issued to assistants and
      // automations) carry narrow scopes checked on the MCP surface only; a
      // platform admin's token must not pass interactive REST admin routes.
      if (request.authKind === "machine") {
        return reply.status(403).send({
          success: false,
          error: { code: "FORBIDDEN", message: "System admin routes need an interactive sign-in" },
        });
      }

      const user = await fastify.prisma.user.findUnique({
        where: { id: request.user.id, deletedAt: null },
        select: { isSystemAdmin: true },
      });

      if (!user?.isSystemAdmin) {
        return reply.status(403).send({
          success: false,
          error: { code: "FORBIDDEN", message: "System admin access required" },
        });
      }
    },
  );
}

export default fp(adminAuthPlugin, {
  name: "admin-auth",
});
