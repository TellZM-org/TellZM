import type { PrismaClient } from "@prisma/client";
import type { User } from "@axon/db";
import type { Redis } from "ioredis";
import type { SocketService } from "./lib/socket-service.js";
import type { FastifyRequest, FastifyReply } from "fastify";

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    redis: Redis;
    socketService: SocketService;
    requireAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }

  interface FastifyRequest {
    user: User | null;
  }
}
