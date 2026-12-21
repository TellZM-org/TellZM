/**
 * Spec 078 T231 — a Redis outage must not stop signed-in requests, and must
 * not admit anyone who would otherwise be refused.
 *
 * The auth plugin's Redis reads are caches (the user cache, the
 * personal-workspace flag). With Redis refusing or hung, a signed-in request is
 * answered from the database. Demo and assistant tokens never read Redis, so
 * they keep refusing. With Redis working, the cache is still used.
 *
 * Goes through the real auth plugin and the real Redis plugin, with REDIS_URL
 * pointed at a refusing or hung server while the app boots (both read it at
 * registration), like auth.welcome-email.test.ts.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import net from "node:net";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import authPlugin from "../auth.plugin.js";
import redisPlugin, { REDIS_COMMAND_TIMEOUT_MS } from "../redis.plugin.js";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_redis_outage_suite";

const CLERK_ID = "user_redis_outage";
const EMAIL = "redis.outage@example.com";
// Set by global-setup to the throwaway test Redis. No fallback: these tests
// flush and write, and whatever else listens on localhost is not theirs.
const WORKING_URL = process.env["REDIS_URL"] ?? "";
if (!WORKING_URL) throw new Error("REDIS_URL must point at the test Redis");
const working = new Redis(WORKING_URL);

const apps: FastifyInstance[] = [];
const servers: net.Server[] = [];
const sockets = new Set<net.Socket>();

afterAll(async () => {
  for (const app of apps) await app.close().catch(() => undefined);
  for (const socket of sockets) socket.destroy();
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
  await working.quit();
});

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

      await working.flushdb();
  await prisma.user.upsert({
    where: { clerkId: CLERK_ID },
    update: { name: "Db Name", deletedAt: null },
    create: { clerkId: CLERK_ID, email: EMAIL, name: "Db Name" },
  });
});

/** A URL nothing listens on: connections are refused at once. */
async function refusingRedisUrl(): Promise<string> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return `redis://127.0.0.1:${port}`;
}

/** A URL for a server that accepts connections and never answers. */
async function hungRedisUrl(): Promise<string> {
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    // accept, read, never reply
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `redis://127.0.0.1:${port}`;
}

/** Boot an app with the real Redis plugin and auth plugin against `redisUrl`. */
async function buildApp(redisUrl: string): Promise<FastifyInstance> {
  const savedUrl = process.env["REDIS_URL"];
  process.env["REDIS_URL"] = redisUrl;
  try {
    const app = Fastify();
    app.decorate("prisma", prisma);
    await app.register(redisPlugin);
    await app.register(authPlugin);
    app.get("/whoami", async (request) => {
      // auth.plugin sets request.user without declaring it on FastifyRequest.
      const { user } = request as FastifyRequest & { user: { id: string; name: string | null } };
      return { id: user.id, name: user.name };
    });
    await app.ready();
    apps.push(app);
    return app;
  } finally {
    if (savedUrl === undefined) {
      delete process.env["REDIS_URL"];
    } else {
      process.env["REDIS_URL"] = savedUrl;
    }
  }
}

const signedIn = { authorization: `Bearer ${CLERK_ID}` };

describe("auth plugin with Redis refusing (T231)", () => {
  it("a signed-in request answers 200 from the database, quickly, on every request", async () => {
    const app = await buildApp(await refusingRedisUrl());
    for (let i = 0; i < 3; i++) {
      const started = Date.now();
      const res = await app.inject({ method: "GET", url: "/whoami", headers: signedIn });
      expect(res.statusCode).toBe(200);
      expect(res.json().name).toBe("Db Name");
      expect(Date.now() - started).toBeLessThan(1500);
    }
  }, 15000);

  it("a demo token is still refused with 401", async () => {
    const app = await buildApp(await refusingRedisUrl());
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: `Bearer demo:${"0".repeat(64)}` },
    });
    expect(res.statusCode).toBe(401);
  }, 15000);

  it("an unknown assistant token is still refused with 401", async () => {
    const app = await buildApp(await refusingRedisUrl());
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ax_not_a_real_token" },
    });
    expect(res.statusCode).toBe(401);
  }, 15000);
});

describe("auth plugin with Redis hung (T231)", () => {
  it("a signed-in request answers 200 within the command timeout, on every request", async () => {
    const app = await buildApp(await hungRedisUrl());
    for (let i = 0; i < 3; i++) {
      const started = Date.now();
      const res = await app.inject({ method: "GET", url: "/whoami", headers: signedIn });
      expect(res.statusCode).toBe(200);
      expect(res.json().name).toBe("Db Name");
      expect(Date.now() - started).toBeLessThan(REDIS_COMMAND_TIMEOUT_MS + 1500);
    }
  }, 15000);

  it("a demo token is still refused with 401", async () => {
    const app = await buildApp(await hungRedisUrl());
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: `Bearer demo:${"0".repeat(64)}` },
    });
    expect(res.statusCode).toBe(401);
  }, 15000);
});

describe("auth plugin with Redis working (T231)", () => {
  it("a first sign-in writes the user cache", async () => {
    await working.del(`user:${CLERK_ID}`);
    const app = await buildApp(WORKING_URL);
    const res = await app.inject({ method: "GET", url: "/whoami", headers: signedIn });
    expect(res.statusCode).toBe(200);
    // The cache write is fire-and-forget; allow it to land.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await working.get(`user:${CLERK_ID}`)).not.toBeNull();
  }, 15000);

  it("the cache is still used: a cached entry answers the request, not the database", async () => {
    const dbUser = await prisma.user.findUniqueOrThrow({ where: { clerkId: CLERK_ID } });
    // Same user, different name: the response name proves which source answered.
    await working.set(
      `user:${CLERK_ID}`,
      JSON.stringify({ ...dbUser, name: "Cached Name" }),
      "EX",
      300,
    );
    const app = await buildApp(WORKING_URL);
    const res = await app.inject({ method: "GET", url: "/whoami", headers: signedIn });
    expect(res.statusCode).toBe(200);
    expect(res.json().name).toBe("Cached Name");
  }, 15000);
});
