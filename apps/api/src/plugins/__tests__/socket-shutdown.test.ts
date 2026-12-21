/**
 * Spec 079 T084, item 4: a restart hands over within the platform's grace period.
 *
 * Measured on a local stack before the fix: with tabs on live pages, the shutdown's live drain took 58 ms and the
 * workers 11 ms, then `fastify.close()` waited 57.8 s: the HTTP server does not close while a socket is connected,
 * and the sockets were only closed by the socket plugin's `onClose` hook, which runs after the server has closed.
 * It ended only when the tabs went away; on UAT Docker killed the process at 10 s. The sockets are now closed in
 * `preClose`, before the server stops listening, so the close no longer waits on the people who are connected.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin, { closeSocketTransports, refuseNewSocketConnections } from "../socket.plugin.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { closeServerPromptly } from "../../lib/shutdown.js";
import { Agent, request as httpRequest } from "node:http";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_shutdown_suite";

let app: FastifyInstance;
let redis: Redis;
let port: number;
let world: TwoWorkspaceWorld;
let closed = false;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  closed = false;
      world = await seedTwoWorkspaces();
  const redisUrl = process.env["REDIS_URL"];
  if (!redisUrl) throw new Error("REDIS_URL must come from the API test global-setup");
  redis = new Redis(redisUrl);
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(socketPlugin, {});
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  if (!closed) await app.close();
  await redis.quit();
});

async function connect(transport: "websocket" | "polling"): Promise<ClientSocket> {
  const client = ioClient(`http://127.0.0.1:${port}`, {
    auth: { token: world.a.owner.clerkId },
    query: { workspaceId: world.a.workspace.id },
    transports: [transport],
    reconnection: false,
  });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("connect_error", reject);
  });
  return client;
}

describe("shutdown with people connected (T084 item 4)", () => {
  it("closes the server at once: connected sockets on either transport are disconnected first, not waited for", async () => {
    const ws = await connect("websocket");
    const polling = await connect("polling");
    const reasons: string[] = [];
    ws.on("disconnect", (reason) => reasons.push(`ws:${reason}`));
    polling.on("disconnect", (reason) => reasons.push(`polling:${reason}`));

    const started = Date.now();
    // Without the fix this waits for the clients to leave by themselves: the test's own timeout ends it.
    await app.close();
    closed = true;
    const took = Date.now() - started;

    expect(took).toBeLessThan(2_000);
    await expect.poll(() => reasons.length, { timeout: 2_000 }).toBe(2);
    // The transport went, never a server "disconnect" (`io server disconnect`), after which a socket.io client does
    // not reconnect by itself: the browser reconnects, to the next process.
    expect(reasons.sort()).toEqual([expect.stringMatching(/^polling:transport (close|error)$/), "ws:transport close"]);
  }, 15_000);

  it("review round 1: the shutdown closes the connections right after the live drain, before the server closes", async () => {
    const ws = await connect("websocket");
    const reasons: string[] = [];
    ws.on("disconnect", (reason) => reasons.push(reason));
    closeSocketTransports();
    await expect.poll(() => reasons, { timeout: 2_000 }).toEqual(["transport close"]);
    // The server itself still listens: the workers and the server close after.
    expect(app.server.listening).toBe(true);
  });
});

/**
 * Spec 079 T084, fourth round (UAT re-walk, finding R1). After the sockets were closed the process went on taking
 * new connections until its server closed: a tab that reconnected in that time (about a second on UAT, while the
 * workers drained) sat on a process that could only answer `retry`, and a handshake under way when the server closed
 * kept the server from closing. A process that is leaving now takes no new connection.
 */
describe("a process that is leaving takes no new socket connection (T084 round 4)", () => {
  /** One connection attempt, without retries: "connected", or the error the client got. */
  async function attempt(transport: "websocket" | "polling"): Promise<string> {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: world.a.owner.clerkId },
      query: { workspaceId: world.a.workspace.id },
      transports: [transport],
      reconnection: false,
    });
    clients.push(client);
    return new Promise<string>((resolve) => {
      client.once("connect", () => resolve("connected"));
      client.once("connect_error", (error: Error) => resolve(error.message));
    });
  }

  it("from the start of the shutdown: connected sockets stay and are answered, a new handshake is refused on either transport", async () => {
    const existing = await connect("websocket");
    refuseNewSocketConnections();
    // The connection that exists is untouched until the transports are closed: its events are still answered.
    const answer = await existing.timeout(2_000).emitWithAck("page:join", { pageId: "no-such-page" });
    expect(answer).toEqual({ ok: false });
    expect(existing.connected).toBe(true);
    // A new one is refused before the connection exists: a transport error, which a socket.io client tries again
    // by itself. Never one of the answers the web client takes as final or as the sign-in having ended.
    for (const transport of ["polling", "websocket"] as const) {
      const outcome = await attempt(transport);
      expect(outcome).not.toBe("connected");
      expect(["FORBIDDEN", "UNAUTHORIZED", "UNAVAILABLE"]).not.toContain(outcome);
    }
    expect(app.server.listening).toBe(true);
  });

  it("closing the transports refuses new connections too, and a tab that keeps trying does not hold the server open", async () => {
    const tab = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: world.a.owner.clerkId },
      query: { workspaceId: world.a.workspace.id },
      reconnection: true,
      reconnectionDelay: 20,
      reconnectionDelayMax: 40,
      randomizationFactor: 0,
    });
    clients.push(tab);
    let connects = 0;
    let failed = 0;
    tab.on("connect", () => (connects += 1));
    tab.io.on("reconnect_error", () => (failed += 1));
    await expect.poll(() => connects, { timeout: 5_000 }).toBe(1);

    closeSocketTransports();
    // The tab tries again at once and keeps trying, as a browser does: every attempt is refused, none connects.
    await expect.poll(() => failed, { timeout: 5_000 }).toBeGreaterThanOrEqual(5);
    expect(connects).toBe(1);
    expect(tab.connected).toBe(false);

    // With attempts still arriving, the server closes at once (before: a connection made after the transports were
    // closed was nobody's to close, and the close waited for it).
    const started = Date.now();
    await app.close();
    closed = true;
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(connects).toBe(1);
  }, 20_000);

  it("the tab reaches the next process by itself", async () => {
    const tab = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: world.a.owner.clerkId },
      query: { workspaceId: world.a.workspace.id },
      reconnection: true,
      reconnectionDelay: 20,
      reconnectionDelayMax: 40,
      randomizationFactor: 0,
    });
    clients.push(tab);
    const seen: string[] = [];
    tab.on("connect", () => seen.push("connect"));
    tab.on("disconnect", (reason) => seen.push(`disconnect:${reason}`));
    await expect.poll(() => seen, { timeout: 5_000 }).toEqual(["connect"]);

    closeSocketTransports();
    await expect.poll(() => seen.length, { timeout: 5_000 }).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 200)); // attempts refused by the process that is leaving
    await app.close();
    closed = true;
    expect(seen).toEqual(["connect", "disconnect:transport close"]);

    // The next process, on the same port.
    const next = Fastify();
    next.decorate("prisma", prisma);
    next.decorate("redis", redis);
    await next.register(socketPlugin, {});
    await next.listen({ port, host: "127.0.0.1" });
    try {
      await expect.poll(() => seen, { timeout: 10_000 }).toEqual(["connect", "disconnect:transport close", "connect"]);
    } finally {
      tab.disconnect();
      await next.close();
    }
  }, 30_000);
});

describe("the server's close does not wait on connections that only stay open (T084 round 4)", () => {
  /** A GET on a connection the client keeps open afterwards, as a browser or a proxy does. Resolves with the status. */
  function get(agent: Agent, path: string): Promise<number> {
    return new Promise((done, fail) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, agent }, (res) => {
        res.resume();
        res.on("end", () => done(res.statusCode ?? 0));
      });
      req.on("error", fail);
      req.end();
    });
  }

  it("a connection that was answering a request when the close began is closed once it goes idle; the request is answered whole", async () => {
    // A second app: a route has to be added before it listens.
    const slow = Fastify();
    slow.get("/slow", async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { done: true };
    });
    await slow.listen({ port: 0, host: "127.0.0.1" });
    const address = slow.server.address();
    if (address === null || typeof address === "string") throw new Error("failed to bind test server");
    const original = port;
    port = address.port;
    const agent = new Agent({ keepAlive: true });
    try {
      const answered = get(agent, "/slow");
      await new Promise((resolve) => setTimeout(resolve, 100)); // the request is being answered
      const started = Date.now();
      await closeServerPromptly(slow);
      const took = Date.now() - started;
      expect(await answered).toBe(200);
      // Not before the answer (about 200 ms more), and not the many seconds the connection would stay open.
      expect(took).toBeGreaterThanOrEqual(150);
      expect(took).toBeLessThan(2_000);
    } finally {
      agent.destroy();
      port = original;
    }
  }, 15_000);
});
