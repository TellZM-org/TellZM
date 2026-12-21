/**
 * Spec 079, Phase 7 fix round 1 (finding I2): an event a client sends the
 * moment it is connected is handled, and nothing of a socket is handled before
 * the checks of its connection (token, user, workspace membership) passed.
 *
 * Before the fix the connection handler awaited the membership query and the
 * workspace room before it registered any handler, so a `page:join`,
 * `draft:join` or `whiteboard:join` sent on `connect` was dropped with no
 * answer. The membership query is slowed down here so the window is wide.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import * as access from "../../services/page/live/access.js";


vi.mock("../../services/page/live/access.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/page/live/access.js")>();
  return { ...actual, pageRoomAccess: vi.fn(actual.pageRoomAccess) };
});

process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_connect_race_suite";

const MEMBERSHIP_DELAY_MS = 400;
/** Set by a test: the membership query fails, as a database that is down does. */
let membershipFails = false;
/** Set by a test: the lookup of the person (a sign-in's user, a demo session) fails the same way (T084, fourth round). */
let personLookupFails = false;

const LOOKUPS: Readonly<Record<string, string>> = { workspaceMember: "findFirst", user: "findFirst", demoSession: "findUnique" };

/** The app's Prisma, with the membership query slowed down, and the lookups a test makes fail. */
function slowMembership(): typeof prisma {
  return new Proxy(prisma, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      const method = typeof prop === "string" ? LOOKUPS[prop] : undefined;
      if (method === undefined || typeof value !== "object" || value === null) {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return new Proxy(value, {
        get(model, key, r) {
          const fn: unknown = Reflect.get(model, key, r);
          if (key !== method || typeof fn !== "function") return typeof fn === "function" ? fn.bind(model) : fn;
          return async (...args: unknown[]) => {
            if (prop === "workspaceMember") {
              await new Promise((resolve) => setTimeout(resolve, MEMBERSHIP_DELAY_MS));
              if (membershipFails) throw new Error("connection to the database lost");
            } else if (personLookupFails) throw new Error("connection to the database lost");
            return fn.apply(model, args);
          };
        },
      });
    },
  });
}

let app: FastifyInstance;
let redis: Redis;
let port: number;
let world: TwoWorkspaceWorld;
let pageId = "";
const clients: ClientSocket[] = [];

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  membershipFails = false;
  personLookupFails = false;
      vi.mocked(access.pageRoomAccess).mockClear();
  world = await seedTwoWorkspaces();
  const page = await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "Race", ownerId: world.a.owner.id } });
  pageId = page.id;
  const redisUrl = process.env["REDIS_URL"];
  if (!redisUrl) throw new Error("REDIS_URL must come from the API test global-setup");
  redis = new Redis(redisUrl);
  app = Fastify();
  app.decorate("prisma", slowMembership());
  app.decorate("redis", redis);
  await app.register(socketPlugin, {});
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  await app.close();
  await redis.quit();
});

type Outcome = { answers: Record<string, unknown>; connected: boolean; connectErrors: string[] };

/**
 * Connects and, in the connect handler itself, sends the three room joins.
 * Waits `ms`, then reports what was answered.
 */
function connectAndJoin(token: string, workspaceId: string, ms: number, reconnection = false): Promise<Outcome> {
  return new Promise((resolve) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      query: { workspaceId },
      reconnection,
      reconnectionDelay: 100,
      reconnectionDelayMax: 200,
      transports: ["websocket"],
    });
    clients.push(client);
    const outcome: Outcome = { answers: {}, connected: false, connectErrors: [] };
    const send = () => {
      client.emit("page:join", { pageId }, (ack: unknown) => (outcome.answers["page:join"] = ack));
      client.emit("draft:join", { draftId: "no-such-draft" }, (ack: unknown) => (outcome.answers["draft:join"] = ack));
      client.emit("whiteboard:join", { whiteboardId: "no-such-board" }, (ack: unknown) => (outcome.answers["whiteboard:join"] = ack));
    };
    client.on("connect", send);
    client.on("connect_error", (err: Error) => outcome.connectErrors.push(err.message));
    setTimeout(() => {
      outcome.connected = client.connected;
      resolve(outcome);
    }, ms);
  });
}

describe("socket connection: events sent on connecting", () => {
  it("a page:join, draft:join and whiteboard:join sent in the connect handler are answered", async () => {
    const outcome = await connectAndJoin(world.a.owner.clerkId, world.a.workspace.id, MEMBERSHIP_DELAY_MS * 4);
    expect(outcome.connected).toBe(true);
    expect(outcome.answers["page:join"]).toMatchObject({ ok: true, canEdit: true });
    expect(outcome.answers["draft:join"]).toBe(false);
    expect(outcome.answers["whiteboard:join"]).toBe(false);
  });

  it("a non-member is refused and none of its events is handled", async () => {
    const outcome = await connectAndJoin(world.b.owner.clerkId, world.a.workspace.id, MEMBERSHIP_DELAY_MS * 4);
    expect(outcome.connected).toBe(false);
    expect(outcome.connectErrors).toEqual(["FORBIDDEN"]);
    expect(outcome.answers).toEqual({});
    expect(vi.mocked(access.pageRoomAccess)).not.toHaveBeenCalled();
  });

  it("a socket with no workspace is refused", async () => {
    const outcome = await connectAndJoin(world.a.owner.clerkId, "", MEMBERSHIP_DELAY_MS * 2);
    expect(outcome.connected).toBe(false);
    expect(outcome.answers).toEqual({});
  });

  it("an expired token is refused as before, with UNAUTHORIZED", async () => {
    verifySessionTokenMock.mockRejectedValueOnce(new Error("expired"));
    const outcome = await connectAndJoin(world.a.owner.clerkId, world.a.workspace.id, MEMBERSHIP_DELAY_MS * 2);
    expect(outcome.connected).toBe(false);
    expect(outcome.connectErrors).toEqual(["UNAUTHORIZED"]);
    expect(outcome.answers).toEqual({});
  });

  it("a refused connection is not tried again by a client that reconnects by itself (as the web client does)", async () => {
    const outcome = await connectAndJoin(world.b.owner.clerkId, world.a.workspace.id, 2_500, true);
    expect(outcome.connected).toBe(false);
    expect(outcome.connectErrors.length).toBeLessThanOrEqual(1);
    expect(outcome.answers).toEqual({});
  });

  it("a membership check that could not be made answers UNAVAILABLE, not FORBIDDEN, and admits nobody (N4)", async () => {
    membershipFails = true;
    const outcome = await connectAndJoin(world.a.owner.clerkId, world.a.workspace.id, MEMBERSHIP_DELAY_MS * 3);
    expect(outcome.connected).toBe(false);
    expect(outcome.connectErrors).toEqual(["UNAVAILABLE"]);
    expect(outcome.answers).toEqual({});
    expect(vi.mocked(access.pageRoomAccess)).not.toHaveBeenCalled();
  });

  it("T084 round 4: a person who could not be looked up is answered UNAVAILABLE, not UNAUTHORIZED: the database being away is not the sign-in having ended", async () => {
    personLookupFails = true;
    const outcome = await connectAndJoin(world.a.owner.clerkId, world.a.workspace.id, MEMBERSHIP_DELAY_MS * 2);
    expect(outcome.connected).toBe(false);
    expect(outcome.connectErrors).toEqual(["UNAVAILABLE"]);
    expect(outcome.answers).toEqual({});
    // With the database back the same token connects.
    personLookupFails = false;
    expect((await connectAndJoin(world.a.owner.clerkId, world.a.workspace.id, MEMBERSHIP_DELAY_MS * 4)).connected).toBe(true);
  });

  it("T084 round 4: a demo session that could not be looked up is answered UNAVAILABLE (the web takes UNAUTHORIZED for a demo token as final)", async () => {
    // Demo sockets are read from the environment when the plugin registers: an app of its own.
    const saved = process.env["DEMO_COMPANION_ENABLED"];
    process.env["DEMO_COMPANION_ENABLED"] = "1";
    const demoApp = Fastify();
    const original = port;
    try {
      demoApp.decorate("prisma", slowMembership());
      demoApp.decorate("redis", redis);
      await demoApp.register(socketPlugin, {});
      await demoApp.listen({ port: 0, host: "127.0.0.1" });
      const address = demoApp.server.address();
      if (address === null || typeof address === "string") throw new Error("failed to bind test server");
      port = address.port;
      const token = `demo:${"a".repeat(64)}`;
      personLookupFails = true;
      expect((await connectAndJoin(token, world.a.workspace.id, 600)).connectErrors).toEqual(["UNAVAILABLE"]);
      // Looked up and not found: the refusal of the token, as before.
      personLookupFails = false;
      expect((await connectAndJoin(token, world.a.workspace.id, 600)).connectErrors).toEqual(["UNAUTHORIZED"]);
    } finally {
      port = original;
      if (saved === undefined) delete process.env["DEMO_COMPANION_ENABLED"];
      else process.env["DEMO_COMPANION_ENABLED"] = saved;
      for (const c of clients.splice(0)) c.disconnect();
      await demoApp.close();
    }
  });
});
