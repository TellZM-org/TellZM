/**
 * Spec 078 T105 follow-up — the health routes must answer when Redis HANGS.
 *
 * Found by booting the built image against a paused Redis (2026-12-12): all
 * three health routes, /health/live included, waited 189 seconds — the
 * global rate limiter counts every request in Redis from an `onRequest` hook,
 * which runs before the handler and its one-second probe budget. A refused
 * connection errors at once; a hung one (frozen host, dropped packets) does
 * not, and that is exactly when a truthful health answer is needed.
 *
 * The suite builds the app with the REAL rate-limit plugin and a Redis client
 * pointed at a TCP server that accepts connections and never answers.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "./setup.js";
import rateLimitPlugin from "../plugins/rate-limit.plugin.js";
import { registerHealthRoutes, DEPENDENCY_TIMEOUT_MS } from "../lib/health.js";

let blackHole: net.Server;
const sockets = new Set<net.Socket>();
let hungRedis: Redis;
let app: FastifyInstance;

beforeAll(async () => {
  blackHole = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    // accept, read, never reply
  });
  await new Promise<void>((resolve) => blackHole.listen(0, "127.0.0.1", resolve));
  const { port } = blackHole.address() as AddressInfo;

  hungRedis = new Redis({
    host: "127.0.0.1",
    port,
    enableReadyCheck: false,
    maxRetriesPerRequest: null,
  });
  hungRedis.on("error", () => undefined);

  app = Fastify({ logger: false });
  app.decorate("prisma", prisma);
  app.decorate("redis", hungRedis);
  await app.register(rateLimitPlugin);
  registerHealthRoutes(app);
  await app.ready();
});

afterAll(async () => {
  hungRedis.disconnect();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => blackHole.close(() => resolve()));
  await app.close().catch(() => undefined);
});

describe("health routes with a Redis that accepts connections and never answers", () => {
  it("GET /health/live answers 200 at once", async () => {
    const started = Date.now();
    const res = await app.inject({ method: "GET", url: "/health/live" });
    expect(res.statusCode).toBe(200);
    expect(Date.now() - started).toBeLessThan(500);
  }, 8000);

  it("GET /health/ready answers 503 within the probe budget and names Redis", async () => {
    const started = Date.now();
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json()["services"]).toEqual({ db: true, redis: false });
    expect(Date.now() - started).toBeLessThan(DEPENDENCY_TIMEOUT_MS + 1500);
  }, 8000);

  it("GET /health?x=1 (with a query string) answers 503 too, not a hang", async () => {
    const res = await app.inject({ method: "GET", url: "/health?x=1" });
    expect(res.statusCode).toBe(503);
  }, 8000);

  it("concurrent readiness calls share one probe", async () => {
    let pings = 0;
    const original = hungRedis.ping.bind(hungRedis);
    hungRedis.ping = ((...args: Parameters<Redis["ping"]>) => {
      pings++;
      return original(...args);
    }) as Redis["ping"];
    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => app.inject({ method: "GET", url: "/health/ready" })),
      );
      expect(results.map((r) => r.statusCode)).toEqual([503, 503, 503, 503, 503]);
      expect(pings).toBe(1);
    } finally {
      hungRedis.ping = original as Redis["ping"];
    }
  }, 8000);
});
