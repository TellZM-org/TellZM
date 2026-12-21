/**
 * Spec 078 T231 — a Redis outage must not stop the API.
 *
 * The limiter counts every request in Redis before its handler runs. With no
 * timeout and skipOnError off, a Redis that refuses made every request fail,
 * and a Redis that hung held every request. The limiter now has its own client
 * with a command timeout and skipOnError on, so the API answers 200 quickly
 * while Redis is down. With a working Redis the limit still applies.
 *
 * The limiter reads REDIS_URL when the plugin registers (as redis.plugin.ts
 * does), so each case points REDIS_URL at its own server for the build.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import net from "node:net";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import rateLimitPlugin, { LIMITER_COMMAND_TIMEOUT_MS } from "../rate-limit.plugin.js";

// Set by global-setup to the throwaway test Redis. No fallback: these tests
// flush and write, and whatever else listens on localhost is not theirs.
const WORKING_URL = process.env["REDIS_URL"] ?? "";
if (!WORKING_URL) throw new Error("REDIS_URL must point at the test Redis");
const working = new Redis(WORKING_URL);

const apps: FastifyInstance[] = [];
const clients: Redis[] = [];
const servers: net.Server[] = [];
const sockets = new Set<net.Socket>();

afterAll(async () => {
  for (const app of apps) await app.close().catch(() => undefined);
  for (const client of clients) client.disconnect();
  for (const socket of sockets) socket.destroy();
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
  await working.quit();
});

beforeEach(async () => {
  await working.flushdb();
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

/** The client the app decorates as fastify.redis, pointed at the same outage. */
function outageClient(url: string): Redis {
  const client = new Redis(url, { enableReadyCheck: false, maxRetriesPerRequest: null });
  client.on("error", () => undefined);
  clients.push(client);
  return client;
}

/** Build an app with the real rate-limit plugin against the given Redis URL. */
async function buildApp(redisUrl: string, decorated: Redis): Promise<FastifyInstance> {
  const savedUrl = process.env["REDIS_URL"];
  process.env["REDIS_URL"] = redisUrl;
  try {
    const app = Fastify();
    app.decorate("redis", decorated);
    await app.register(rateLimitPlugin);
    app.get(
      "/limited",
      { config: { rateLimit: { max: 1, timeWindow: "1 minute" } } },
      async () => ({ ok: true }),
    );
    app.get("/global", async () => ({ ok: true }));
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

describe("rate-limit.plugin with Redis down (T231)", () => {
  it("a Redis that refuses connections: every request still answers 200 at once", async () => {
    const url = await refusingRedisUrl();
    const app = await buildApp(url, outageClient(url));

    for (let i = 0; i < 3; i++) {
      const started = Date.now();
      const res = await app.inject({ method: "GET", url: "/global" });
      expect(res.statusCode).toBe(200);
      expect(Date.now() - started).toBeLessThan(1000);
    }
  }, 15000);

  it("a Redis that hangs: every request answers 200 within the command timeout", async () => {
    const url = await hungRedisUrl();
    const app = await buildApp(url, outageClient(url));

    for (let i = 0; i < 3; i++) {
      const started = Date.now();
      const res = await app.inject({ method: "GET", url: "/global" });
      expect(res.statusCode).toBe(200);
      expect(Date.now() - started).toBeLessThan(LIMITER_COMMAND_TIMEOUT_MS + 1500);
    }
  }, 15000);

  it("with a working Redis the limit still applies (second request is 429)", async () => {
    const app = await buildApp(WORKING_URL, working);

    const first = await app.inject({ method: "GET", url: "/limited" });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({ method: "GET", url: "/limited" });
    expect(second.statusCode).toBe(429);
    expect(second.json().error.code).toBe("RATE_LIMIT_EXCEEDED");
  }, 15000);
});
