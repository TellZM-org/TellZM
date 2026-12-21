// Public form routes — token-scoped rate-limit keys (security review P2 / item A),
// and (spec 078 T020) per-VISITOR buckets behind one shared edge address.
import { describe, it, expect, afterEach } from "vitest";
import Fastify from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import baseFormViewsRoute from "../base-form-views.route.js";
import rateLimitPlugin from "../../plugins/rate-limit.plugin.js";

type RateLimitCfg = {
  max?: number;
  timeWindow?: string;
  keyGenerator?: (request: {
    headers?: Record<string, string | string[] | undefined>;
    params?: { token?: string };
    ip: string;
  }) => string;
};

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

describe("public form routes — token-scoped rate limiting (A)", () => {
  it("each route keys the bucket as <ip>:<token>:<route-tag>", async () => {
    const app = Fastify();
    app.decorate("prisma", prisma);
    const routes: Array<{
      method: string | string[];
      url: string;
      config?: { rateLimit?: RateLimitCfg };
    }> = [];
    app.addHook("onRoute", (opts) => {
      routes.push({
        method: opts.method,
        url: opts.url,
        config: opts.config as { rateLimit?: RateLimitCfg } | undefined,
      });
    });
    await app.register(baseFormViewsRoute);
    await app.ready();

    const isMethod = (r: (typeof routes)[number], m: string) =>
      Array.isArray(r.method) ? r.method.includes(m) : r.method === m;

    const schemaRoute = routes.find(
      (r) => r.url === "/forms/views/:token" && isMethod(r, "GET"),
    );
    const submitRoute = routes.find(
      (r) => r.url === "/forms/views/:token/submit" && isMethod(r, "POST"),
    );
    const relationsRoute = routes.find(
      (r) => r.url === "/forms/views/:token/relations/:fieldId" && isMethod(r, "GET"),
    );

    expect(schemaRoute?.config?.rateLimit).toBeTruthy();
    expect(submitRoute?.config?.rateLimit).toBeTruthy();
    expect(relationsRoute?.config?.rateLimit).toBeTruthy();

    expect(schemaRoute?.config?.rateLimit?.max).toBe(120);
    expect(submitRoute?.config?.rateLimit?.max).toBe(30);
    expect(relationsRoute?.config?.rateLimit?.max).toBe(90);
    expect(schemaRoute?.config?.rateLimit?.timeWindow).toBe("1 minute");

    const fakeReq = { headers: {}, params: { token: "pub_tok_abc" }, ip: "203.0.113.7" };
    const schemaKey = schemaRoute!.config!.rateLimit!.keyGenerator!(fakeReq);
    const submitKey = submitRoute!.config!.rateLimit!.keyGenerator!(fakeReq);
    const relationsKey = relationsRoute!.config!.rateLimit!.keyGenerator!(fakeReq);

    expect(schemaKey).toBe("203.0.113.7:pub_tok_abc:form-schema");
    expect(submitKey).toBe("203.0.113.7:pub_tok_abc:form-submit");
    expect(relationsKey).toBe("203.0.113.7:pub_tok_abc:form-relations");
    expect(schemaKey).not.toBe(submitKey);

    await app.close();
  });

  // Spec 078 T020: on production request.ip is an edge node of the hosting
  // platform, so two visitors on one connection address must not share a
  // bucket. With CLIENT_IP_HEADER=x-real-ip their distinct header values
  // separate them; a forged X-Forwarded-For must not merge them again.
  it("two visitors behind one edge address do not share a bucket (CLIENT_IP_HEADER=x-real-ip)", async () => {
    setIpHeaderEnv("x-real-ip");
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("redis", new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379"));
    await app.register(rateLimitPlugin);
    await app.register(baseFormViewsRoute);
    await app.ready();

    // Unknown token → 404, which still passes through the limiter and
    // carries its x-ratelimit-remaining header. GET schema route max = 120.
    const injectAs = (realIp: string) =>
      app.inject({
        method: "GET",
        url: "/forms/views/tok_bucket_probe_unknown",
        remoteAddress: "10.0.0.9",
        headers: { "x-real-ip": realIp, "x-forwarded-for": "198.51.100.9, 10.0.0.9" },
      });

    const visitorA1 = await injectAs("203.0.114.1");
    expect(visitorA1.statusCode).toBe(404);
    expect(Number(visitorA1.headers["x-ratelimit-remaining"])).toBe(119);

    // Visitor B's FIRST request still has a full bucket behind the same edge.
    const visitorB1 = await injectAs("203.0.114.2");
    expect(visitorB1.statusCode).toBe(404);
    expect(Number(visitorB1.headers["x-ratelimit-remaining"])).toBe(119);

    // Visitor A's second request decrements HER bucket only.
    const visitorA2 = await injectAs("203.0.114.1");
    expect(visitorA2.statusCode).toBe(404);
    expect(Number(visitorA2.headers["x-ratelimit-remaining"])).toBe(118);

    await app.close();
  });
});
