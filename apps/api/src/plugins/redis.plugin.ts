import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { waitForRedisReady } from "../lib/redis-ready.js";

/**
 * Spec 078 T231. The longest any command on the shared client may take. A
 * Redis that accepts connections and never answers would otherwise hold each
 * request that reads it. Set well above a healthy round trip (a few ms on the
 * same network) and well below a human-noticeable delay.
 */
export const REDIS_COMMAND_TIMEOUT_MS = 1000;

export default fp(async function redisPlugin(fastify: FastifyInstance) {
  const redisUrl = process.env["REDIS_URL"] ?? "redis://localhost:6379";
  const redis = new Redis(redisUrl, {
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    // While Redis is unreachable a command fails at once instead of queueing
    // behind reconnects (ioredis would otherwise retry for tens of seconds
    // before giving up). Callers decide what a failed read means: the auth
    // plugin falls back to the database, the rest of the API reports the error.
    enableOfflineQueue: false,
  });

  redis.on("error", (err: Error) => {
    fastify.log.error({ err }, "Redis connection error");
  });

  redis.on("connect", () => {
    fastify.log.info("Redis connected");
  });

  await waitForRedisReady(redis);

  fastify.decorate("redis", redis);

  fastify.addHook("onClose", async () => {
    // disconnect, not quit: quit waits for a reply a hung Redis never sends.
    redis.disconnect();
    fastify.log.info("Redis disconnected");
  });
});
