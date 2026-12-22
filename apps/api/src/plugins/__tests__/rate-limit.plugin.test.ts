/**
 * rate-limit.plugin — errorResponseBuilder throws an Error carrying the 429
 * statusCode (so it's 429 not 500, and < 500 skips Sentry), and the plugin's
 * onSend hook shapes the body into the app envelope
 * `{ success:false, error:{ code:"RATE_LIMIT_EXCEEDED", message } }`.
 *
 * Spec 078 T020 — the global limiter's keyGenerator is clientAddress(request):
 * with CLIENT_IP_HEADER set, two visitors arriving on the same connection
 * address but carrying different values of that header get separate buckets
 * (on production request.ip is an edge node shared by many visitors).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import Fastify from "fastify";
import { Redis } from "ioredis";
import rateLimitPlugin from "../rate-limit.plugin.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

const ENV_KEY = "CLIENT_IP_HEADER";
let savedEnv: string | undefined;

/** Set CLIENT_IP_HEADER for the current case, saving the prior value. */
function setIpHeaderEnv(value: string | undefined): void {
  savedEnv = process.env[ENV_KEY];
  if (value === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = value;
  }
}

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = savedEnv;
  }
});

afterAll(async () => {
  await redis.quit();
});

beforeEach(async () => {
  await redis.flushdb();
});

async function buildApp() {
  const app = Fastify();
  app.decorate("redis", redis);
  app.setErrorHandler<Error & { statusCode?: number }>(async (err, request, reply) => {
    const statusCode = (err as { statusCode?: number }).statusCode ?? 500;
    const errWithResponse = err as Error & { response?: unknown };
    if (errWithResponse.response) {
      return reply.status(statusCode).send(errWithResponse.response);
    }
    return reply.status(statusCode).send({ success: false, error: { code: "INTERNAL_ERROR", message: err.message } });
  });
  await app.register(rateLimitPlugin);
  app.get(
    "/limited",
    { config: { rateLimit: { max: 1, timeWindow: "1 minute" } } },
    async () => ({ ok: true }),
  );
  // No route-level rateLimit config → the global 1000/min default applies.
  app.get("/global", async () => ({ ok: true }));
  await app.ready();
  return app;
}

describe("rate-limit.plugin errorResponseBuilder", () => {
  it("returns 429 with RATE_LIMIT_EXCEEDED envelope when over limit (not 500)", async () => {
    const app = await buildApp();

    const first = await app.inject({ method: "GET", url: "/limited" });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({ method: "GET", url: "/limited" });
    expect(second.statusCode).toBe(429);
    const body = second.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("RATE_LIMIT_EXCEEDED");
    expect(second.headers["retry-after"]).toBeTruthy();
    expect(second.headers["x-ratelimit-limit"]).toBeTruthy();

    await app.close();
  });
});

describe("rate-limit.plugin keyGenerator", () => {
  it("with CLIENT_IP_HEADER=x-real-ip, two visitors on one connection address get separate global buckets", async () => {
    setIpHeaderEnv("x-real-ip");
    const app = await buildApp();

    // Same remoteAddress (the edge node) on every request; the SAME forged
    // X-Forwarded-For on both — only X-Real-IP, the header the platform is
    // proven to overwrite, may separate the buckets. The global max is 1000
    // (not configurable per route here), so assert on x-ratelimit-remaining
    // rather than exhausting the bucket.
    const injectAs = (realIp: string) =>
      app.inject({
        method: "GET",
        url: "/global",
        remoteAddress: "10.0.0.1",
        headers: { "x-real-ip": realIp, "x-forwarded-for": "1.2.3.4" },
      });

    const visitorA1 = await injectAs("203.0.113.1");
    expect(visitorA1.statusCode).toBe(200);
    expect(Number(visitorA1.headers["x-ratelimit-remaining"])).toBe(999);

    const visitorB1 = await injectAs("203.0.113.2");
    expect(visitorB1.statusCode).toBe(200);
    // Visitor B's first request still has a FULL bucket — it is not the
    // bucket visitor A just consumed from.
    expect(Number(visitorB1.headers["x-ratelimit-remaining"])).toBe(999);

    // Visitor A's second request decrements HER bucket only.
    const visitorA2 = await injectAs("203.0.113.1");
    expect(visitorA2.statusCode).toBe(200);
    expect(Number(visitorA2.headers["x-ratelimit-remaining"])).toBe(998);

    await app.close();
  });
});
