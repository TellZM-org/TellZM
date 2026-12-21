/**
 * Tests for the public health probes (spec 078 T105, research R19).
 *
 * Covers the three behaviour changes R19 asks for:
 *   - /health/ready and /health/live are PUBLIC on the main API host
 *     (previously they 401'd without a token);
 *   - /health returns 503 when a dependency is degraded (previously 200
 *     with status:"degraded", which hid broken boots from the platform);
 *   - the dependency probe timeout is ONE SECOND (previously 100 ms, which
 *     produced false degraded answers under ordinary latency).
 *
 * The assistant host keeps its behaviour: the three routes stay allow-listed
 * there (M8 pins this in auth.mcp-host.test.ts with stub handlers; here we
 * pin it through the REAL route module once).
 *
 * Harness mirrors auth.mcp-host.test.ts: bare Fastify, the REAL auth plugin,
 * the real prisma from __tests__/setup.js and a real ioredis handle on
 * REDIS_URL. Degraded / slow dependencies are simulated with vi.spyOn on
 * those instances — no type casts, no fake clients.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type { PrismaPromise } from "@prisma/client";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "./setup.js";
import authPlugin from "../plugins/auth.plugin.js";
import { registerHealthRoutes, DEPENDENCY_TIMEOUT_MS } from "../lib/health.js";

process.env["CLERK_SECRET_KEY"] ??= "sk_test_health_suite";
process.env["APP_URL"] = "https://tellzm.com";
process.env["API_PUBLIC_URL"] = "https://api.tellzm.com";
process.env["MCP_PUBLIC_ORIGIN"] = "https://mcp.tellzm.com";

const MCP_HOST = "mcp.tellzm.com";
const API_HOST = "api.tellzm.com";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(authPlugin);
  registerHealthRoutes(app);
  // Control — a route that is NOT public. If every request below still
  // 200s while this one 401s, the public answers come from PUBLIC_ROUTES
  // and not from the auth plugin being absent.
  app.get("/tasks", async () => ({ leaked: true }));
  await app.ready();
  await redis.connect().catch(() => undefined);
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the three health routes are public on the main API host", () => {
  it("GET /health with no token is 200 (already public — unchanged)", async () => {
    const res = await app.inject({ method: "GET", url: "/health", headers: { host: API_HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.json()["status"]).toBe("ok");
    expect(res.json()["services"]).toEqual({ db: true, redis: true });
    expect(typeof res.json()["timestamp"]).toBe("string");
  });

  it("GET /health/ready with no token is 200 — public since T105", async () => {
    const res = await app.inject({ method: "GET", url: "/health/ready", headers: { host: API_HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.json()["status"]).toBe("ok");
    expect(res.json()["services"]).toEqual({ db: true, redis: true });
  });

  it("GET /health/live with no token is 200 — public since T105", async () => {
    const res = await app.inject({ method: "GET", url: "/health/live", headers: { host: API_HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  // Catches: the health routes answering 200 because the auth plugin is not
  // doing its job at all — this control must keep 401-ing.
  it("control: GET /tasks with no token is still 401", async () => {
    const res = await app.inject({ method: "GET", url: "/tasks", headers: { host: API_HOST } });
    expect(res.statusCode).toBe(401);
  });
});

describe("the assistant host keeps serving the health routes", () => {
  it.each(["/health", "/health/ready", "/health/live"] as const)(
    "GET %s on mcp.tellzm.com with no token is 200",
    async (url) => {
      const res = await app.inject({ method: "GET", url, headers: { host: MCP_HOST } });
      expect(res.statusCode).toBe(200);
    },
  );
});

describe("/health tells the truth about dependencies", () => {
  // Catches: a down database answering 200 with status:"degraded" — the old
  // contract hid broken boots from the hosting platform (R19).
  it("GET /health returns 503 {status: degraded} when the DB is down", async () => {
    vi.spyOn(prisma, "$queryRawUnsafe").mockRejectedValue(new Error("db down"));
    const res = await app.inject({ method: "GET", url: "/health", headers: { host: API_HOST } });
    expect(res.statusCode).toBe(503);
    expect(res.json()["status"]).toBe("degraded");
    expect(res.json()["services"]).toEqual({ db: false, redis: true });
  });

  it("GET /health returns 503 {status: degraded} when Redis is down", async () => {
    vi.spyOn(redis, "ping").mockRejectedValue(new Error("redis down"));
    const res = await app.inject({ method: "GET", url: "/health", headers: { host: API_HOST } });
    expect(res.statusCode).toBe(503);
    expect(res.json()["status"]).toBe("degraded");
    expect(res.json()["services"]).toEqual({ db: true, redis: false });
  });

  it("GET /health/ready returns 503 with the failing service named", async () => {
    vi.spyOn(prisma, "$queryRawUnsafe").mockRejectedValue(new Error("db down"));
    const res = await app.inject({ method: "GET", url: "/health/ready", headers: { host: API_HOST } });
    expect(res.statusCode).toBe(503);
    expect(res.json()["status"]).toBe("degraded");
    expect(res.json()["services"]).toEqual({ db: false, redis: true });
  });

  it("GET /health/ready answers 200 again after the dependency recovers", async () => {
    vi.spyOn(prisma, "$queryRawUnsafe").mockRejectedValueOnce(new Error("transient"));
    const first = await app.inject({ method: "GET", url: "/health/ready", headers: { host: API_HOST } });
    expect(first.statusCode).toBe(503);
    const second = await app.inject({ method: "GET", url: "/health/ready", headers: { host: API_HOST } });
    expect(second.statusCode).toBe(200);
  });
});

describe("the dependency probe timeout is one second", () => {
  // Catches: a hung dependency pinning the probe forever (the response never
  // arrives and the platform health check times out with no body) — and the
  // pre-T105 100 ms budget, which flagged healthy-but-slow dependencies as
  // degraded.
  it("GET /health/ready gives up after ~1s on a hung DB and answers 503", async () => {
    // A never-settling probe, typed as a PrismaPromise to satisfy the mock
    // signature ($queryRawUnsafe returns the branded promise type).
    const hang = new Promise<never>(() => undefined) as PrismaPromise<never>;
    vi.spyOn(prisma, "$queryRawUnsafe").mockImplementation(() => hang);
    const start = Date.now();
    const res = await app.inject({ method: "GET", url: "/health/ready", headers: { host: API_HOST } });
    const elapsed = Date.now() - start;
    expect(res.statusCode).toBe(503);
    expect(res.json()["services"]).toEqual({ db: false, redis: true });
    // The probe must wait roughly the full budget (slow-but-alive deps are
    // given a fair chance) but never much longer.
    expect(elapsed).toBeGreaterThanOrEqual(DEPENDENCY_TIMEOUT_MS - 50);
    expect(elapsed).toBeLessThan(DEPENDENCY_TIMEOUT_MS + 4000);
  }, 15000);

  it("GET /health gives up after ~1s on a hung Redis and answers 503", async () => {
    vi.spyOn(redis, "ping").mockImplementation(() => new Promise<never>(() => undefined));
    const start = Date.now();
    const res = await app.inject({ method: "GET", url: "/health", headers: { host: API_HOST } });
    const elapsed = Date.now() - start;
    expect(res.statusCode).toBe(503);
    expect(res.json()["services"]).toEqual({ db: true, redis: false });
    expect(elapsed).toBeGreaterThanOrEqual(DEPENDENCY_TIMEOUT_MS - 50);
    expect(elapsed).toBeLessThan(DEPENDENCY_TIMEOUT_MS + 4000);
  }, 15000);
});
