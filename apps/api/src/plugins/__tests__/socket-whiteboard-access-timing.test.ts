/**
 * Review round 2 (hotfix, live board access) — timing cases that need the
 * access lookup under the test's control. `resolveWhiteboardRoomAccess` is
 * wrapped: in "real" mode it runs as in production; in "hang" mode every
 * lookup never settles (a database stall); in "hold" mode one user's lookups
 * wait until the test settles them.
 *
 * Same harness as socket-whiteboard-access.test.ts (real plugin, real HTTP
 * server, real socket.io-client connections, `verifyToken` mocked per token).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import type { WhiteboardAccessLevel } from "@axon/shared-types";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin, { type SocketPluginOptions } from "../socket.plugin.js";


type Held = { userId: string; whiteboardId: string; settle: (level: WhiteboardAccessLevel) => void };
const lookup = vi.hoisted(() => ({
  mode: "real" as "real" | "hang" | "hold",
  holdUserId: "",
  held: [] as Held[],
}));

vi.mock("../../lib/whiteboard-room-access.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../lib/whiteboard-room-access.js")>();
  return {
    ...orig,
    resolveWhiteboardRoomAccess: (
      db: PrismaClient,
      userId: string,
      socketWorkspaceId: string,
      whiteboardId: string,
    ): Promise<WhiteboardAccessLevel> => {
      if (lookup.mode === "hang") return new Promise<WhiteboardAccessLevel>(() => {});
      if (lookup.mode === "hold" && userId === lookup.holdUserId) {
        return new Promise<WhiteboardAccessLevel>((settle) => lookup.held.push({ userId, whiteboardId, settle }));
      }
      return orig.resolveWhiteboardRoomAccess(db, userId, socketWorkspaceId, whiteboardId);
    },
  };
});

process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_whiteboard_access_timing_suite";

type Token = "token-owner" | "token-other";

let app: FastifyInstance;
let port: number;
let ownerId: string;
let otherId: string;
let workspaceId: string;
let boardId: string;
let pageBoardId: string;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  lookup.mode = "real";
  lookup.holdUserId = "";
  lookup.held = [];
  verifySessionTokenMock.mockImplementation(async (token: string) => {
    if (token === "token-owner") return { sub: "user_tim_owner", sid: null, fva: null };
    if (token === "token-other") return { sub: "user_tim_other", sid: null, fva: null };
    throw new Error(`unexpected token in timing test: ${token}`);
  });
  ownerId = (await prisma.user.create({ data: { clerkId: "user_tim_owner", email: "tim-owner@example.com", name: "Owner" } })).id;
  otherId = (await prisma.user.create({ data: { clerkId: "user_tim_other", email: "tim-other@example.com", name: "Other" } })).id;
  const ws = await prisma.workspace.create({
    data: { name: "TimWs", slug: "tim-ws", company: { create: { name: "TimCo", slug: "tim-co" } } },
  });
  workspaceId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: ownerId, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: otherId, isActive: true } });
  boardId = (await prisma.whiteboard.create({ data: { workspaceId, kind: "diagram", title: "Lib", ownerId } })).id;
  const pageId = (await prisma.page.create({ data: { workspaceId, ownerId, title: "Host" } })).id;
  pageBoardId = (
    await prisma.whiteboard.create({ data: { workspaceId, kind: "diagram", title: "OnPage", ownerId, homePageId: pageId } })
  ).id;
  await prisma.whiteboardPermission.create({
    data: { whiteboardId: boardId, subjectType: "USER", subjectId: otherId, level: "EDIT", grantedById: ownerId },
  });
});

afterEach(async () => {
  lookup.mode = "real";
  for (const h of lookup.held.splice(0)) h.settle("NONE");
  for (const c of clients.splice(0)) c.disconnect();
  await app.close();
});

async function startServer(opts: SocketPluginOptions) {
  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(socketPlugin, opts);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
}

function connect(token: Token): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      query: { workspaceId },
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
    });
    clients.push(client);
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve(client);
      else reject(new Error("expected member socket to connect and stay connected"));
    };
    const timer = setTimeout(() => settle(client.connected === true), 800);
    client.on("disconnect", () => settle(false));
    client.on("connect_error", () => settle(false));
  });
}

function emitAck<T>(client: ClientSocket, event: string, data: unknown, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack timed out`)), timeoutMs);
    client.emit(event, data, (ack: T) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

const joinBoard = (client: ClientSocket, id: string) => emitAck<boolean>(client, "whiteboard:join", { whiteboardId: id });

type LockAck = { granted: boolean; state: { holderUserId: string | null } };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (cond()) return true;
    await sleep(2);
  }
  return cond();
}

describe("whiteboard room — review round 2", () => {
  it("an allowed editor stays connected through a database stall, and works again after it", async () => {
    // The reviewer's probe, scaled down: lookups hang, the editor keeps
    // moving the cursor (presence at 20/s) once its cached access expired.
    // b3c43db5 disconnected it when its queue passed the limit.
    await startServer({ whiteboardAccessTtlMs: 300, whiteboardAccessLookupTimeoutMs: 200, boardQueueMaxEvents: 20 });
    const owner = await connect("token-owner");
    const editor = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(editor, boardId)).toBe(true);

    let disconnected = false;
    editor.on("disconnect", () => {
      disconnected = true;
    });
    lookup.mode = "hang";
    await sleep(350);
    for (let i = 0; i < 60; i++) {
      editor.emit("whiteboard:presence", { whiteboardId: boardId, x: i, y: i, selectedIds: [] });
      await sleep(50);
    }
    expect(disconnected).toBe(false);
    expect(editor.connected).toBe(true);

    // The stall ends: after the remembered failure lapses, presence flows again.
    lookup.mode = "real";
    await sleep(2_300);
    const seen = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 2000);
      owner.on("whiteboard:presence", (p: { userId: string }) => {
        if (p.userId === otherId) {
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
    editor.emit("whiteboard:presence", { whiteboardId: boardId, x: 1, y: 1, selectedIds: [] });
    expect(await seen).toBe(true);
  });

  it("no lock is left behind when a lost-view drop lands between a lock request's access check and the lock being set", async () => {
    // Forces the interleaving: the lock request reads a fresh cached EDIT
    // while the re-check's lookup is held; the test then settles the lookup
    // the queue is waiting on and, N microtask ticks later, the re-check's
    // lookup with NONE — for every N in a range wide enough to cover the
    // window between the request's access check and `boardLocks.set`, in both
    // orders within a tick (phase 0: the queue's lookup settles first; phase
    // 1: the drop's chain starts first). Small N drop the socket before the
    // request is checked (refused); large N after the lock is set (the drop
    // frees it). Either way the owner must be able to take the lock.
    const TTL = 1000;
    await startServer({ whiteboardAccessTtlMs: TTL });
    const owner = await connect("token-owner");
    expect(await joinBoard(owner, boardId)).toBe(true);
    const other = await connect("token-other");

    for (let k = 0; k <= 81; k++) {
      const phase = k % 2;
      const n = k >> 1;
      lookup.mode = "real";
      for (const h of lookup.held.splice(0)) h.settle("EDIT");
      // A fresh EDIT in the cache (joins always look up afresh).
      expect(await joinBoard(other, boardId)).toBe(true);
      lookup.holdUserId = otherId;
      lookup.mode = "hold";

      // A join of another board holds the queue; the lock request waits behind it.
      other.emit("whiteboard:join", { whiteboardId: pageBoardId });
      other.emit("whiteboard:lock_request", { whiteboardId: boardId, name: "Other" });
      // Wait for both held lookups: the queued join's, then the periodic re-check's for the board.
      const ready = await waitFor(
        () =>
          lookup.held.some((h) => h.whiteboardId === pageBoardId) &&
          lookup.held.some((h) => h.whiteboardId === boardId),
        TTL * 2,
      );
      expect(ready).toBe(true);
      const joinLookup = lookup.held.find((h) => h.whiteboardId === pageBoardId);
      const recheckLookup = lookup.held.find((h) => h.whiteboardId === boardId);
      lookup.held = lookup.held.filter((h) => h !== joinLookup && h !== recheckLookup);
      lookup.mode = "real";

      // Both settle from this one macrotask; the drop lands N ticks later.
      const dropLater = async () => {
        for (let i = 0; i < n; i++) await null;
        recheckLookup?.settle("NONE");
      };
      if (phase === 0) {
        joinLookup?.settle("VIEW");
        void dropLater();
      } else {
        void dropLater();
        joinLookup?.settle("VIEW");
      }

      await sleep(150);
      // No lock may outlive the drop: the owner can take it.
      const ack = await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId });
      expect({ n, phase, granted: ack.granted, holder: ack.state.holderUserId }).toEqual({ n, phase, granted: true, holder: ownerId });
      other.emit("whiteboard:leave", { whiteboardId: pageBoardId });
      owner.emit("whiteboard:lock_release", { whiteboardId: boardId });
      await sleep(20);
    }
  }, 120_000);
});
