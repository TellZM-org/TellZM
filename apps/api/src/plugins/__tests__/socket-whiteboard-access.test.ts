/**
 * Hotfix — the live board connection (`whiteboard:{id}` room) enforces the
 * board's own access rules, the same ones the REST read and save paths use
 * (lib/whiteboard-permissions.ts):
 *   - `whiteboard:join` needs view access; a board the caller may not see
 *     answers exactly like a missing one (ack false).
 *   - `drawio_patch`, `drawio_resync`, `lock_request`, `lock_takeover` need
 *     edit access; a refused event is not relayed and a refused lock answers
 *     `granted: false`.
 *   - presence needs view access only.
 *   - access is re-checked while connected: within the access window a lost
 *     edit right stops writes and a lost view right drops the socket from the
 *     room.
 *
 * Real plugin, real HTTP server, real socket.io-client connections (same
 * harness as socket-whiteboard-lock.test.ts): `verifyToken` is mocked per
 * token so each client resolves to its own user.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_whiteboard_access_suite";

/** Short access window so the mid-session tests need not wait 30 s. */
const ACCESS_TTL_MS = 300;

type Token = "token-owner" | "token-other";

let app: FastifyInstance;
let port: number;
let ownerId: string;
let otherId: string;
let workspaceId: string;
let boardId: string;
let foreignBoardId: string;
let pageId: string;
let pageBoardId: string;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  verifySessionTokenMock.mockImplementation(async (token: string) => {
    if (token === "token-owner") return { sub: "user_acc_owner", sid: null, fva: null };
    if (token === "token-other") return { sub: "user_acc_other", sid: null, fva: null };
    throw new Error(`unexpected token in access test: ${token}`);
  });

  ownerId = (
    await prisma.user.create({ data: { clerkId: "user_acc_owner", email: "acc-owner@example.com", name: "Owner" } })
  ).id;
  otherId = (
    await prisma.user.create({ data: { clerkId: "user_acc_other", email: "acc-other@example.com", name: "Other" } })
  ).id;

  const ws = await prisma.workspace.create({
    data: { name: "AccWs", slug: "acc-ws", company: { create: { name: "AccCo", slug: "acc-co" } } },
  });
  workspaceId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: ownerId, isActive: true, role: "MEMBER" } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: otherId, isActive: true, role: "MEMBER" } });

  // A library diagram owned by `owner`. `other` is a plain member of the same
  // workspace with no grant on it — today the REST read answers 404 for them.
  boardId = (
    await prisma.whiteboard.create({ data: { workspaceId, kind: "diagram", title: "Lib", ownerId } })
  ).id;

  // A board in another workspace that `other` owns: the socket connects for
  // `workspaceId`, so this board stays out of reach regardless.
  const foreignWs = await prisma.workspace.create({
    data: { name: "AccForeign", slug: "acc-foreign", company: { create: { name: "AccFCo", slug: "acc-f-co" } } },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: foreignWs.id, userId: otherId, isActive: true } });
  foreignBoardId = (
    await prisma.whiteboard.create({
      data: { workspaceId: foreignWs.id, kind: "diagram", title: "Foreign", ownerId: otherId },
    })
  ).id;

  // A page-embedded board: access follows the page (members view by default,
  // edit needs a page grant).
  pageId = (await prisma.page.create({ data: { workspaceId, ownerId, title: "Host" } })).id;
  pageBoardId = (
    await prisma.whiteboard.create({
      data: { workspaceId, kind: "diagram", title: "OnPage", ownerId, homePageId: pageId },
    })
  ).id;

  await startServer();
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  await app.close();
});

/** Small queue byte budget so the memory bound is testable with modest payloads. */
const QUEUE_MAX_BYTES = 256 * 1024;

async function startServer(extra: { boardQueueMaxEvents?: number } = {}) {
  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(socketPlugin, {
    whiteboardAccessTtlMs: ACCESS_TTL_MS,
    boardQueueMaxBytes: QUEUE_MAX_BYTES,
    ...extra,
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
}

/** Replace the server (registered in beforeEach) with one using other options. */
async function restartServer(extra: { boardQueueMaxEvents?: number }) {
  for (const c of clients.splice(0)) c.disconnect();
  await app.close();
  await startServer(extra);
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

function joinBoard(client: ClientSocket, id: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("whiteboard:join ack timed out")), 3000);
    client.emit("whiteboard:join", { whiteboardId: id }, (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    });
  });
}

type LockAck = { granted: boolean; state: { whiteboardId: string; holderUserId: string | null } };

function emitAck<T>(client: ClientSocket, event: string, data: unknown, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack timed out`)), timeoutMs);
    client.emit(event, data, (ack: T) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function onceEvent<T>(client: ClientSocket, event: string, timeoutMs = 800): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    client.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

/** Collects every event of the given names a client receives from now on. */
function record(client: ClientSocket, events: string[]): string[] {
  const seen: string[] = [];
  for (const e of events) client.on(e, () => seen.push(e));
  return seen;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function grant(whiteboardId: string, userId: string, level: "VIEW" | "EDIT") {
  await prisma.whiteboardPermission.create({
    data: { whiteboardId, subjectType: "USER", subjectId: userId, level, grantedById: ownerId },
  });
}

const patchFor = (id: string, seq: number) => ({ whiteboardId: id, patch: { u: [{ id: `n${seq}` }] }, checksum: `c${seq}`, seq });

describe("whiteboard room — view access gates the join", () => {
  it("a member without access cannot join and receives nothing from the room", async () => {
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);

    expect(await joinBoard(other, boardId)).toBe(false);

    const seen = record(other, [
      "whiteboard:presence",
      "whiteboard:drawio_patch",
      "whiteboard:drawio_resync",
      "whiteboard:lock_state",
      "whiteboard:presence_request",
    ]);
    owner.emit("whiteboard:presence", { whiteboardId: boardId, x: 1, y: 2, selectedIds: [] });
    owner.emit("whiteboard:drawio_patch", patchFor(boardId, 1));
    owner.emit("whiteboard:drawio_resync", { whiteboardId: boardId, reason: "mcp_edit" });
    expect((await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId })).granted).toBe(true);
    await sleep(500);
    expect(seen).toEqual([]);

    // …and what it sends is not relayed either.
    const ownerGot = record(owner, ["whiteboard:presence", "whiteboard:drawio_patch"]);
    other.emit("whiteboard:presence", { whiteboardId: boardId, x: 1, y: 1, selectedIds: [] });
    other.emit("whiteboard:drawio_patch", patchFor(boardId, 2));
    await sleep(500);
    expect(ownerGot).toEqual([]);
  });

  it("a hidden board answers exactly like a missing one", async () => {
    const other = await connect("token-other");
    expect(await joinBoard(other, boardId)).toBe(false);
    expect(await joinBoard(other, "wb_does_not_exist")).toBe(false);
  });

  it("a board in another workspace is still refused, even to its owner", async () => {
    const other = await connect("token-other");
    expect(await joinBoard(other, foreignBoardId)).toBe(false);
  });
});

describe("whiteboard room — a view-only person", () => {
  it("joins and exchanges presence, but cannot patch, resync, lock or take over", async () => {
    await grant(boardId, otherId, "VIEW");
    const owner = await connect("token-owner");
    const viewer = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(viewer, boardId)).toBe(true);

    // Presence works both ways.
    const viewerSawOwner = onceEvent<{ userId: string }>(viewer, "whiteboard:presence");
    owner.emit("whiteboard:presence", { whiteboardId: boardId, x: 5, y: 6, selectedIds: [] });
    expect((await viewerSawOwner)?.userId).toBe(ownerId);
    const ownerSawViewer = onceEvent<{ userId: string }>(owner, "whiteboard:presence");
    viewer.emit("whiteboard:presence", { whiteboardId: boardId, x: 7, y: 8, selectedIds: [] });
    expect((await ownerSawViewer)?.userId).toBe(otherId);

    // The viewer still receives the owner's patches.
    const viewerGotPatch = onceEvent(viewer, "whiteboard:drawio_patch");
    owner.emit("whiteboard:drawio_patch", patchFor(boardId, 1));
    expect(await viewerGotPatch).toBeDefined();

    // Owner holds the lock; the viewer's writes are all refused.
    expect((await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId })).granted).toBe(true);
    const ownerGot = record(owner, ["whiteboard:drawio_patch", "whiteboard:drawio_resync", "whiteboard:lock_state"]);

    viewer.emit("whiteboard:drawio_patch", patchFor(boardId, 9));
    viewer.emit("whiteboard:drawio_resync", { whiteboardId: boardId, reason: "mcp_edit" });
    const req = await emitAck<LockAck>(viewer, "whiteboard:lock_request", { whiteboardId: boardId, name: "V" });
    expect(req.granted).toBe(false);
    const take = await emitAck<LockAck>(viewer, "whiteboard:lock_takeover", { whiteboardId: boardId, name: "V" });
    expect(take.granted).toBe(false);
    await sleep(400);
    expect(ownerGot).toEqual([]);

    // The owner still holds the lock.
    const again = await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId });
    expect(again.granted).toBe(true);
    expect(again.state.holderUserId).toBe(ownerId);
  });

  it("a free lock is not granted to a viewer", async () => {
    await grant(boardId, otherId, "VIEW");
    const viewer = await connect("token-other");
    expect(await joinBoard(viewer, boardId)).toBe(true);
    const req = await emitAck<LockAck>(viewer, "whiteboard:lock_request", { whiteboardId: boardId });
    expect(req.granted).toBe(false);
    expect(req.state.holderUserId).toBeNull();
  });
});

describe("whiteboard room — an editor works as before", () => {
  it("an EDIT grant can patch, resync and take the lock", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const editor = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(editor, boardId)).toBe(true);

    const gotPatch = onceEvent<{ actorId: string; seq: number }>(owner, "whiteboard:drawio_patch");
    editor.emit("whiteboard:drawio_patch", patchFor(boardId, 3));
    const p = await gotPatch;
    expect(p?.actorId).toBe(otherId);
    expect(p?.seq).toBe(3);

    const gotResync = onceEvent<{ reason: string }>(owner, "whiteboard:drawio_resync");
    editor.emit("whiteboard:drawio_resync", { whiteboardId: boardId, reason: "mcp_edit" });
    expect((await gotResync)?.reason).toBe("mcp_edit");

    expect((await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId })).granted).toBe(true);
    const take = await emitAck<LockAck>(editor, "whiteboard:lock_takeover", { whiteboardId: boardId });
    expect(take.granted).toBe(true);
    expect(take.state.holderUserId).toBe(otherId);
  });

  it("relays a burst of patches in the order they were sent", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const editor = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(editor, boardId)).toBe(true);

    const seqs: number[] = [];
    owner.on("whiteboard:drawio_patch", (m: { seq: number }) => seqs.push(m.seq));
    for (let i = 1; i <= 20; i++) editor.emit("whiteboard:drawio_patch", patchFor(boardId, i));
    await sleep(600);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("presence sent right after the join (no ack wait, as the client does) is still relayed", async () => {
    const owner = await connect("token-owner");
    expect(await joinBoard(owner, boardId)).toBe(true);
    await grant(boardId, otherId, "VIEW");
    const viewer = await connect("token-other");

    const ownerSaw = onceEvent<{ userId: string }>(owner, "whiteboard:presence", 1500);
    viewer.emit("whiteboard:join", { whiteboardId: boardId });
    viewer.emit("whiteboard:presence", { whiteboardId: boardId, x: 0, y: 0, selectedIds: [] });
    expect((await ownerSaw)?.userId).toBe(otherId);
  });
});

describe("whiteboard room — access changes while connected", () => {
  it("a removed edit right stops writes within the access window, the viewer stays in the room", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const editor = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(editor, boardId)).toBe(true);

    const first = onceEvent(owner, "whiteboard:drawio_patch");
    editor.emit("whiteboard:drawio_patch", patchFor(boardId, 1));
    expect(await first).toBeDefined();

    await prisma.whiteboardPermission.updateMany({
      where: { whiteboardId: boardId, subjectId: otherId },
      data: { level: "VIEW" },
    });
    await sleep(ACCESS_TTL_MS * 3);

    const ownerGot = record(owner, ["whiteboard:drawio_patch"]);
    editor.emit("whiteboard:drawio_patch", patchFor(boardId, 2));
    expect((await emitAck<LockAck>(editor, "whiteboard:lock_request", { whiteboardId: boardId })).granted).toBe(false);
    await sleep(400);
    expect(ownerGot).toEqual([]);

    // Still a viewer: still receives the owner's patches.
    const viewerGot = onceEvent(editor, "whiteboard:drawio_patch");
    owner.emit("whiteboard:drawio_patch", patchFor(boardId, 3));
    expect(await viewerGot).toBeDefined();
  });

  it("a removed view right drops the socket from the room, even when it sends nothing", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(other, boardId)).toBe(true);

    const ownerSawLeft = onceEvent<{ userId: string }>(owner, "whiteboard:presence_left", ACCESS_TTL_MS * 6);
    await prisma.whiteboardPermission.deleteMany({ where: { whiteboardId: boardId, subjectId: otherId } });
    expect((await ownerSawLeft)?.userId).toBe(otherId);

    const otherGot = record(other, ["whiteboard:drawio_patch", "whiteboard:presence"]);
    owner.emit("whiteboard:drawio_patch", patchFor(boardId, 1));
    owner.emit("whiteboard:presence", { whiteboardId: boardId, x: 1, y: 1, selectedIds: [] });
    const ownerGot = record(owner, ["whiteboard:drawio_patch"]);
    other.emit("whiteboard:drawio_patch", patchFor(boardId, 2));
    await sleep(400);
    expect(otherGot).toEqual([]);
    expect(ownerGot).toEqual([]);
  });

  it("a deactivated member loses the room and its lock", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(other, boardId)).toBe(true);
    expect((await emitAck<LockAck>(other, "whiteboard:lock_request", { whiteboardId: boardId })).granted).toBe(true);

    const freed = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ACCESS_TTL_MS * 6);
      owner.on("whiteboard:lock_state", (s: { holderUserId: string | null }) => {
        if (s.holderUserId === null) {
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
    await prisma.workspaceMember.updateMany({ where: { workspaceId, userId: otherId }, data: { isActive: false } });
    expect(await freed).toBe(true);
    expect((await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId })).granted).toBe(true);
  });
});

describe("whiteboard room — a page-embedded board follows the page", () => {
  it("a member with default page view joins but cannot patch", async () => {
    const owner = await connect("token-owner");
    const member = await connect("token-other");
    expect(await joinBoard(owner, pageBoardId)).toBe(true);
    expect(await joinBoard(member, pageBoardId)).toBe(true);

    const ownerGot = record(owner, ["whiteboard:drawio_patch"]);
    member.emit("whiteboard:drawio_patch", patchFor(pageBoardId, 1));
    await sleep(400);
    expect(ownerGot).toEqual([]);
  });

  it("a page edit grant lets the member patch", async () => {
    await prisma.pagePermission.create({
      data: { pageId, subjectType: "user", subjectId: otherId, level: "edit", grantedById: ownerId },
    });
    const owner = await connect("token-owner");
    const member = await connect("token-other");
    expect(await joinBoard(owner, pageBoardId)).toBe(true);
    expect(await joinBoard(member, pageBoardId)).toBe(true);

    const got = onceEvent<{ actorId: string }>(owner, "whiteboard:drawio_patch");
    member.emit("whiteboard:drawio_patch", patchFor(pageBoardId, 1));
    expect((await got)?.actorId).toBe(otherId);
  });
});

/**
 * Review round 1 — the reviewer's sequences against bf52a9df.
 */
describe("whiteboard room — review round 1", () => {
  const randomJoins = (client: ClientSocket, n: number) => {
    for (let i = 0; i < n; i++) client.emit("whiteboard:join", { whiteboardId: `wb_flood_${i}_${Math.random()}` });
  };

  it("a revoked socket cannot stay in the room by flooding its own queue (the re-check does not queue)", async () => {
    // A queue limit high enough that the flood is never cut off: only the
    // re-check running outside the queue can drop the socket here.
    await restartServer({ boardQueueMaxEvents: 1_000_000 });
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(other, boardId)).toBe(true);

    await prisma.whiteboardPermission.deleteMany({ where: { whiteboardId: boardId, subjectId: otherId } });
    // A sustained flood (the reviewer's probe: ~46,000 joins in 3 s), faster
    // than the server drains it, for several access windows.
    const until = Date.now() + ACCESS_TTL_MS * 5;
    while (Date.now() < until) {
      randomJoins(other, 3_000);
      await sleep(50);
    }

    const otherGot = record(other, ["whiteboard:drawio_patch"]);
    owner.emit("whiteboard:drawio_patch", patchFor(boardId, 1));
    await sleep(400);
    expect(otherGot).toEqual([]);
  });

  it("events past the queue limit are dropped; the socket stays connected and works once it drains", async () => {
    // Review round 2: over the limit the event is dropped, not the socket —
    // the web client does not reconnect after a server-side disconnect.
    await grant(boardId, otherId, "VIEW");
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(other, boardId)).toBe(true);
    let disconnected = false;
    other.on("disconnect", () => {
      disconnected = true;
    });
    randomJoins(other, 5_000);
    await sleep(1_500);
    expect(disconnected).toBe(false);
    expect(other.connected).toBe(true);
    // Once drained, its events flow again.
    await sleep(1_500);
    const seen = onceEvent<{ userId: string }>(owner, "whiteboard:presence", 3000);
    other.emit("whiteboard:presence", { whiteboardId: boardId, x: 3, y: 3, selectedIds: [] });
    expect((await seen)?.userId).toBe(otherId);
  });

  it("payloads past the byte budget are dropped; the socket stays connected and order is kept", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(other, boardId)).toBe(true);
    let disconnected = false;
    other.on("disconnect", () => {
      disconnected = true;
    });
    const seqs: number[] = [];
    owner.on("whiteboard:drawio_patch", (m: { seq: number }) => seqs.push(m.seq));
    // Joins of the page board (each several queries) hold the queue while the
    // large patches arrive behind them: 10 × 40 KB > the 256 KB budget.
    for (let i = 0; i < 30; i++) other.emit("whiteboard:join", { whiteboardId: pageBoardId });
    const big = "x".repeat(40 * 1024);
    for (let i = 1; i <= 10; i++) {
      other.emit("whiteboard:drawio_patch", { whiteboardId: boardId, patch: { big }, checksum: `b${i}`, seq: i });
    }
    await sleep(2_500);
    expect(disconnected).toBe(false);
    expect(other.connected).toBe(true);
    expect(seqs.length).toBeGreaterThan(0);
    expect(seqs.length).toBeLessThan(10);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
  });

  it("events still queued at disconnect do nothing: no ghost presence, no lock held by a dead socket", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);
    expect(await joinBoard(other, boardId)).toBe(true);

    const afterLeft: string[] = [];
    let left = false;
    owner.on("whiteboard:presence_left", () => {
      left = true;
    });
    owner.on("whiteboard:presence", (p: { userId: string }) => {
      if (left && p.userId === otherId) afterLeft.push("presence");
    });
    owner.on("whiteboard:lock_state", (s: { holderUserId: string | null }) => {
      if (s.holderUserId === otherId) afterLeft.push("lock_state");
    });

    // Joins of another board (each a database lookup) hold the queue; the
    // lock request and presence wait behind them. Once they are on the wire
    // (the client drops what it has not sent when it disconnects in the same
    // tick), the socket goes away while they are still queued on the server.
    for (let i = 0; i < 120; i++) other.emit("whiteboard:join", { whiteboardId: pageBoardId });
    other.emit("whiteboard:lock_request", { whiteboardId: boardId, name: "Other" });
    other.emit("whiteboard:presence", { whiteboardId: boardId, x: 1, y: 1, selectedIds: [] });
    await sleep(150);
    other.disconnect();

    await sleep(4000);
    expect(left).toBe(true);
    expect(afterLeft).toEqual([]);
    const ack = await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId });
    expect(ack.granted).toBe(true);
  });

  it("lock_request then lock_release run in that order: no lock is left behind", async () => {
    await grant(boardId, otherId, "EDIT");
    const owner = await connect("token-owner");
    const other = await connect("token-other");
    expect(await joinBoard(owner, boardId)).toBe(true);

    other.emit("whiteboard:join", { whiteboardId: boardId });
    other.emit("whiteboard:lock_request", { whiteboardId: boardId, name: "Other" });
    other.emit("whiteboard:lock_release", { whiteboardId: boardId });

    await sleep(500);
    const ack = await emitAck<LockAck>(owner, "whiteboard:lock_request", { whiteboardId: boardId });
    expect(ack.granted).toBe(true);
  });
});
