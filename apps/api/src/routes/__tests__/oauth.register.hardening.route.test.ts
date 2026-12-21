/**
 * Pins the hardening of POST /register (spec 078, T072 part B) — public,
 * unauthenticated RFC 7591 dynamic client registration.
 *
 * Two defences are pinned here:
 *
 * 1. Per-address rate limit — at most 10 registrations per hour per client
 *    address (clientAddress from lib/client-address.ts, Redis INCR+EXPIRE
 *    counter like the demo limiter). Over the limit → 429 with the standard
 *    error envelope and a Retry-After header. Redis errors fail open (warn +
 *    answer) so a limiter outage never blocks legitimate registration.
 *
 * 2. Redirect-URI validation per OAuth 2.1 / RFC 8252 — every redirect_uris
 *    entry must be an absolute URL that is https:, or http: only for loopback
 *    hosts (localhost / 127.0.0.1 / [::1]), or a private-use custom scheme
 *    containing a dot (com.example.app:/callback). javascript:, data:, file:,
 *    vbscript:, about:, blob:, plain http to non-loopback hosts, URLs with a
 *    fragment and empty lists are refused with 400 invalid_redirect_uri in
 *    the OAuth error shape.
 *
 * Every refused form is paired with a control: a legitimate registration
 * still succeeding next to it.
 *
 * Known redirect URIs in the repo that MUST keep passing (the validator was
 * checked against all of them before being written):
 *   - Claude (seed-oauth-clients.ts):    https://claude.ai/api/mcp/callback
 *   - ChatGPT (seed-oauth-clients.ts):   https://chat.openai.com/api/mcp/callback
 *   - n8n (packages/register-oauth-cli): http://localhost:5678/rest/oauth2-credential/callback
 *   - verify-mcp-isolation.ts script:    http://localhost/callback
 *
 * Harness: bare Fastify, real prisma + real ioredis on REDIS_URL, the REAL
 * oauth route plugin. setup.ts's shared beforeEach truncates the DB and
 * flushes Redis between tests, so counters never leak across cases.
 * CLIENT_IP_HEADER is cleared for the suite (the limit keys on request.ip,
 * controlled via app.inject remoteAddress) and restored after each case.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import oauthRoute from "../oauth.route.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

const IP_HEADER_ENV = "CLIENT_IP_HEADER";
let savedIpHeaderEnv: string | undefined;

beforeEach(async () => {
  // The shared beforeEach in setup.ts has already truncated the DB and
  // flushed Redis. OAuthClient is not in that truncate list, so clear it here.
  await prisma.oAuthClient.deleteMany({});
  savedIpHeaderEnv = process.env[IP_HEADER_ENV];
  delete process.env[IP_HEADER_ENV];
});

afterEach(() => {
  if (savedIpHeaderEnv === undefined) {
    delete process.env[IP_HEADER_ENV];
  } else {
    process.env[IP_HEADER_ENV] = savedIpHeaderEnv;
  }
});

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(oauthRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);
});

function postRegister(remoteAddress: string, redirectUris: unknown, body?: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/register",
    remoteAddress,
    payload: { redirect_uris: redirectUris, ...body },
  });
}

describe("POST /register redirect-URI validation", () => {
  const ALLOWED_FORMS: Array<[string, string]> = [
    ["https absolute URL (Claude, seed-oauth-clients.ts)", "https://claude.ai/api/mcp/callback"],
    ["https absolute URL (ChatGPT, seed-oauth-clients.ts)", "https://chat.openai.com/api/mcp/callback"],
    ["http to localhost (n8n CLI example)", "http://localhost:5678/rest/oauth2-credential/callback"],
    ["http to localhost (verify-mcp-isolation.ts)", "http://localhost/callback"],
    ["http to 127.0.0.1", "http://127.0.0.1:8080/cb"],
    ["http to [::1]", "http://[::1]/cb"],
    ["private-use custom scheme containing a dot", "com.example.app:/callback"],
  ];

  for (const [label, uri] of ALLOWED_FORMS) {
    it(`accepts ${label}`, async () => {
      const res = await postRegister("203.0.113.10", [uri]);
      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body) as { client_id?: string; redirect_uris?: string[] };
      expect(body.client_id?.startsWith("mcp_")).toBe(true);
      expect(body.redirect_uris).toEqual([uri]);
    });
  }

  const REFUSED_FORMS: Array<[string, unknown]> = [
    ["javascript: scheme", ["javascript:alert(1)"]],
    ["data: scheme", ["data:text/html,<h1>hi</h1>"]],
    ["file: scheme", ["file:///etc/passwd"]],
    ["vbscript: scheme", ["vbscript:msgbox"]],
    ["about: scheme", ["about:blank"]],
    ["blob: scheme", ["blob:https://a.com/x"]],
    ["plain http to a non-loopback host", ["http://evil.example.com/cb"]],
    ["plain http to a LAN address", ["http://192.168.1.10:5678/rest/oauth2-credential/callback"]],
    ["URL with a fragment", ["https://a.com/cb#frag"]],
    ["custom scheme without a dot", ["myapp://callback"]],
    ["not a URL at all", ["not a url"]],
    ["empty list", []],
    ["redirect_uris missing", undefined],
  ];

  for (const [label, uris] of REFUSED_FORMS) {
    it(`refuses ${label} with 400 invalid_redirect_uri`, async () => {
      const res = await postRegister("203.0.113.11", uris);
      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.body) as { error?: string; error_description?: string };
      expect(body.error).toBe("invalid_redirect_uri");
      expect(typeof body.error_description).toBe("string");
    });
  }

  it("control: a legitimate https registration still succeeds next to the refusals", async () => {
    const res = await postRegister("203.0.113.12", ["https://good.example.com/cb"]);
    expect(res.statusCode).toBe(201);
  });
});

describe("POST /register per-address rate limit", () => {
  it("the 11th registration from one address within the hour is 429; another address still succeeds", async () => {
    const limitedAddress = "203.0.113.50";
    for (let i = 1; i <= 10; i++) {
      const res = await postRegister(limitedAddress, ["https://ratelimit.test/cb"]);
      expect(res.statusCode).toBe(201);
    }

    const eleventh = await postRegister(limitedAddress, ["https://ratelimit.test/cb"]);
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.headers["retry-after"]).toBeDefined();
    const body = JSON.parse(eleventh.body) as {
      success?: boolean;
      error?: { code?: string; message?: string };
    };
    expect(body.success).toBe(false);
    expect(body.error?.code).toBe("RATE_LIMITED");

    // Control: a different address has its own bucket.
    const other = await postRegister("203.0.113.51", ["https://ratelimit.test/cb"]);
    expect(other.statusCode).toBe(201);
  });
});

describe("POST /register fails open when Redis is unavailable", () => {
  it("a Redis error in the limiter still lets a legitimate registration answer", async () => {
    // A REAL Redis client pointed at an unreachable port: commands reject
    // immediately (no offline queue), exercising the fail-open path with the
    // real ioredis error semantics instead of a hand-rolled stub.
    const brokenRedis = new Redis({
      host: "127.0.0.1",
      port: 6390,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
      lazyConnect: true,
      connectTimeout: 500,
    });
    brokenRedis.on("error", () => {
      /* expected — the unreachable server is the point */
    });

    const brokenApp = Fastify();
    brokenApp.decorate("prisma", prisma);
    brokenApp.decorate("redis", brokenRedis);
    await brokenApp.register(oauthRoute);
    await brokenApp.ready();
    try {
      const res = await brokenApp.inject({
        method: "POST",
        url: "/register",
        remoteAddress: "203.0.113.60",
        payload: { redirect_uris: ["https://failopen.test/cb"] },
      });
      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body) as { client_id?: string };
      expect(body.client_id?.startsWith("mcp_")).toBe(true);
    } finally {
      await brokenApp.close();
      await brokenRedis.quit().catch(() => undefined);
    }
  });
});
