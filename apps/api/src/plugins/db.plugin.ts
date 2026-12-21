import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { prisma } from "@axon/db";

export default fp(async function dbPlugin(fastify: FastifyInstance) {
  await prisma.$connect();
  fastify.log.info("Database connected");

  prisma.$on("query" as never, (e: { duration: number; query: string }) => {
    if (e.duration > 500) {
      fastify.log.warn({ duration: e.duration, query: e.query }, "Slow query detected");
    }
  });

  fastify.decorate("prisma", prisma);

  fastify.addHook("onClose", async () => {
    await prisma.$disconnect();
    fastify.log.info("Database disconnected");
  });
});
