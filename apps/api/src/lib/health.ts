/**
 * Health probes (spec 078 T105, research R19 — "Health tells the truth").
 *
 * Extracted from src/index.ts so the routes are testable end-to-end
 * (__tests__/health.test.ts registers them on a bare app next to the real
 * auth plugin). index.ts registers them with registerHealthRoutes(fastify)
 * — the routes are still index.ts-registered, not part of
 * routes/register-routes.ts, which the access-manifest test relies on
 * (INLINE_HEALTH_KEYS).
 *
 * Contract (contracts/api-changes.md):
 *   GET /health        200 when every dependency answers, 503 when any is
 *                      degraded (previously always 200 with a degraded flag —
 *                      that hid broken boots from the hosting platform).
 *   GET /health/ready  same probe, 200/503, no timestamp body. Public since
 *                      T105 (was sign-in only) — the deploy smoke step and
 *                      the uptime monitor poll it.
 *   GET /health/live   always 200 — process is up; no dependency check.
 *
 * Dependency probes are bounded by ONE SECOND each (previously 100 ms,
 * which flagged healthy-but-slow dependencies as degraded under ordinary
 * latency). A probe that loses the race does not hold the route open: the
 * answer ships when the budget expires, and the timer is cleared so a fast
 * dependency never keeps the event loop alive for the full budget.
 */
import type { FastifyInstance } from "fastify";

export const DEPENDENCY_TIMEOUT_MS = 1000;

/** Race `promise` against a `ms` budget; clear the timer either way. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("dependency probe timed out")), ms);
  });
  try {
    return await Promise.race([promise, budget]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeDependencies(fastify: FastifyInstance): Promise<{ db: boolean; redis: boolean }> {
  let dbOk = false;
  let redisOk = false;

  try {
    await withTimeout(fastify.prisma.$queryRawUnsafe("SELECT 1"), DEPENDENCY_TIMEOUT_MS);
    dbOk = true;
  } catch {
    // db unreachable or slower than the budget
  }

  try {
    const pong = await withTimeout(fastify.redis.ping(), DEPENDENCY_TIMEOUT_MS);
    redisOk = pong === "PONG";
  } catch {
    // redis unreachable or slower than the budget
  }

  return { db: dbOk, redis: redisOk };
}

export function registerHealthRoutes(fastify: FastifyInstance): void {
  // One probe at a time: callers that arrive while a probe is running share
  // its result. The health routes are not rate limited (see
  // plugins/rate-limit.plugin.ts), so this is what keeps a burst of calls
  // from becoming a burst of database and Redis round trips.
  let inFlight: Promise<{ db: boolean; redis: boolean }> | null = null;
  const probe = (): Promise<{ db: boolean; redis: boolean }> => {
    if (!inFlight) {
      inFlight = probeDependencies(fastify).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };

  fastify.get("/health", async (_request, reply) => {
    const { db, redis } = await probe();
    const healthy = db && redis;
    return reply
      .status(healthy ? 200 : 503)
      .send({
        status: healthy ? "ok" : "degraded",
        services: { db, redis },
        timestamp: new Date().toISOString(),
      });
  });

  fastify.get("/health/ready", async (_request, reply) => {
    const { db, redis } = await probe();
    const healthy = db && redis;
    return reply
      .status(healthy ? 200 : 503)
      .send({ status: healthy ? "ok" : "degraded", services: { db, redis } });
  });

  // Liveness — the process is up. No dependency check: a brief cache or DB
  // outage must never make the platform restart the container (R19 keeps
  // this route for the platform's continuous check; /health/ready is for
  // deploy smoke + external monitors).
  fastify.get("/health/live", async () => {
    return { status: "ok" };
  });
}
