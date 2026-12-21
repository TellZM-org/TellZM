import fp from "fastify-plugin";
import rateLimit from "@fastify/rate-limit";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import { clientAddress } from "../lib/client-address.js";
import { waitForRedisReady } from "../lib/redis-ready.js";

/**
 * Routes the limiter never counts (spec 078 T105). The counter lives in Redis
 * and is read from an `onRequest` hook, before any handler: a Redis that
 * accepts connections but does not answer therefore stalled EVERY route,
 * including the health routes whose job is to report exactly that (measured
 * on the built image against a paused Redis: 189 seconds, /health/live
 * included). The health handlers do their own bounded work — one shared
 * dependency probe at a time, one second per dependency — so leaving them
 * uncounted cannot be used to load the database.
 */
const UNCOUNTED_PATHS: ReadonlySet<string> = new Set(["/health", "/health/ready", "/health/live"]);

/**
 * Spec 078 T231. The longest one limiter command may take. A Redis that
 * accepts connections and never answers would otherwise hold every request
 * before its handler; past this the request goes on without being counted.
 */
export const LIMITER_COMMAND_TIMEOUT_MS = 500;

export default fp(async (fastify: FastifyInstance) => {
  // Spec 078 T231: the limiter has its OWN Redis client. fastify.redis is also
  // read by auth and policy, and nothing else should time out with the
  // limiter. Nothing blocks on this client either (BullMQ opens its own
  // connections), so the command timeout cannot break a blocking command.
  // enableOfflineQueue off: while Redis is down, a count fails at once instead
  // of queueing behind the reconnect.
  const limiterRedis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379", {
    commandTimeout: LIMITER_COMMAND_TIMEOUT_MS,
    enableOfflineQueue: false,
  });
  limiterRedis.on("error", (err: Error) => {
    fastify.log.warn({ err }, "Rate-limit Redis error: requests pass uncounted");
  });
  // disconnect, not quit: quit waits for a reply that a hung Redis never sends.
  fastify.addHook("onClose", async () => {
    limiterRedis.disconnect();
  });

  await waitForRedisReady(limiterRedis);

  await fastify.register(rateLimit, {
    max: 1000,
    timeWindow: "1 minute",
    redis: limiterRedis,
    // Spec 078 T231: a counter that cannot be read lets the request through.
    // The API keeps serving without rate limits while Redis is down.
    skipOnError: true,
    allowList: (request) => UNCOUNTED_PATHS.has(request.url.split("?")[0] ?? request.url),
    keyGenerator: (request) => {
      // Spec 078 T020: key the bucket on clientAddress() — on the production
      // hosting platform request.ip is an edge node shared by many visitors,
      // so keying on it gave every visitor behind one node a single counter.
      return clientAddress(request);
    },
    // @fastify/rate-limit v9 THROWS the errorResponseBuilder return value. We
    // throw an Error carrying the 429 (or 403 on ban) statusCode so the status
    // is correct and — being < 500 — the global error handler skips the
    // Sentry/"Unhandled error" path. The client-facing BODY is shaped by the
    // onSend hook below (a thrown error is serialized by Fastify's default
    // error serializer to `{statusCode,error,message}`, so attaching a custom
    // `.response` object here does NOT reach the client — onSend is what does).
    errorResponseBuilder: (_request, context) => {
      const ctx = context as typeof context & { statusCode: number };
      const err = new Error("Rate limit exceeded") as Error & { statusCode: number };
      err.statusCode = ctx.statusCode;
      return err;
    },
  });

  // Normalize throttled responses to the app envelope
  // `{ success: false, error: { code, message } }`. Scoped strictly to 429s
  // that carry the `retry-after` header @fastify/rate-limit sets, so no other
  // response is touched. The retry window is read back from that header.
  fastify.addHook("onSend", async (_request, reply, payload) => {
    if (reply.statusCode !== 429) return payload;
    const retryAfter = reply.getHeader("retry-after");
    if (retryAfter === undefined) return payload;
    const seconds = Array.isArray(retryAfter) ? retryAfter[0] : String(retryAfter);
    const message = seconds
      ? `Rate limit exceeded. Try again in ${seconds} seconds.`
      : "Rate limit exceeded.";
    return JSON.stringify({
      success: false,
      error: { code: "RATE_LIMIT_EXCEEDED", message },
    });
  });
});
