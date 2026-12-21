/**
 * Feature 066 Phase 3, Task 1 — server-authoritative per-board advisory edit
 * lock (drawio) over Socket.io.
 *
 * Boots the real plugin against a real HTTP server + real socket.io-client
 * connections, mirroring socket-whiteboard-room.test.ts's harness. Unlike
 * that file (which reuses a single mocked identity for both clients),
 * lock semantics need two DISTINCT users so we can assert `holderUserId`
 * actually differs between A and B — verifyToken is mocked to branch on the
 * auth token string so each client resolves to its own clerkId.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_whiteboard_lock_suite";

let app: FastifyInstance;
let port: number;
let userAId: string;
let userBId: string;
let workspaceId: string;
let whiteboardId: string;
let clientA: ClientSocket | null = null;
let clientB: ClientSocket | null = null;

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  await prisma.whiteboard.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  verifySessionTokenMock.mockImplementation(async (token: string) => {
    if (token === "token-a") return { sub: "user_lock_a", sid: null, fva: null };
    if (token === "token-b") return { sub: "user_lock_b", sid: null, fva: null };
    throw new Error(`unexpected token in lock test: ${token}`);
  });

  userAId = (
    await prisma.user.create({
      data: { clerkId: "user_lock_a", email: "lock-a@example.com", name: "Lock A" },
    })
  ).id;
  userBId = (
    await prisma.user.create({
      data: { clerkId: "user_lock_b", email: "lock-b@example.com", name: "Lock B" },
    })
  ).id;

  const ws = await prisma.workspace.create({
    data: { name: "LockWs", slug: "lock-ws", company: { create: { name: "LockCo", slug: "lock-co" } } },
  });
  workspaceId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: userAId, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: userBId, isActive: true } });

  const wb = await prisma.whiteboard.create({
    data: { workspaceId, kind: "diagram", title: "T", ownerId: userAId },
  });
  whiteboardId = wb.id;
  // B edits A's library board through an explicit grant. The live room
  // follows the board's access rules (view to join, edit for the lock), so
  // without it B — a plain member — could not join at all.
  await prisma.whiteboardPermission.create({
    data: { whiteboardId, subjectType: "USER", subjectId: userBId, level: "EDIT", grantedById: userAId },
  });

  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(socketPlugin);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
});

afterEach(async () => {
  clientA?.disconnect();
  clientB?.disconnect();
  clientA = null;
  clientB = null;
  await app.close();
});

// Mirrors socket-whiteboard-room.test.ts's settle-window reasoning: the
// transport-level "connect" fires before the async connection handler's
// workspace-membership DB check completes, so resolve from the FINAL
// connected state after a settle window rather than the bare event.
function connectAsMember(token: "token-a" | "token-b"): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      query: { workspaceId },
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
    });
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
    const timer = setTimeout(() => reject(new Error("whiteboard:join ack timed out")), 2000);
    client.emit("whiteboard:join", { whiteboardId: id }, (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    });
  });
}

type LockState =
  | { whiteboardId: string; holderUserId: string; holderName: string | null; expiresAt: number }
  | { whiteboardId: string; holderUserId: null };

type LockAck = { granted: boolean; state: LockState };

function emitAck<T>(client: ClientSocket, event: string, data: unknown, timeoutMs = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack timed out`)), timeoutMs);
    client.emit(event, data, (ack: T) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function onceEvent<T>(client: ClientSocket, event: string, timeoutMs = 1000): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    client.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe("Socket.io whiteboard advisory edit lock", () => {
  it("grants a lock_request when free, and broadcasts lock_state to other board members", async () => {
    clientA = await connectAsMember("token-a");
    clientB = await connectAsMember("token-b");
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bReceivedState = onceEvent<LockState>(clientB, "whiteboard:lock_state");

    const ack = await emitAck<LockAck>(clientA, "whiteboard:lock_request", {
      whiteboardId,
      name: "Lock A",
    });

    expect(ack.granted).toBe(true);
    expect(ack.state.holderUserId).toBe(userAId);

    const broadcast = await bReceivedState;
    expect(broadcast).toBeDefined();
    expect(broadcast?.holderUserId).toBe(userAId);
  });

  it("acks granted:false with the current holder's state when a non-holder requests a held lock", async () => {
    clientA = await connectAsMember("token-a");
    clientB = await connectAsMember("token-b");
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const aAck = await emitAck<LockAck>(clientA, "whiteboard:lock_request", { whiteboardId, name: "Lock A" });
    expect(aAck.granted).toBe(true);

    const bAck = await emitAck<LockAck>(clientB, "whiteboard:lock_request", { whiteboardId, name: "Lock B" });
    expect(bAck.granted).toBe(false);
    expect(bAck.state.holderUserId).toBe(userAId);
  });

  it("lock_takeover grants unconditionally and the displaced holder learns via lock_state", async () => {
    clientA = await connectAsMember("token-a");
    clientB = await connectAsMember("token-b");
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const aAck = await emitAck<LockAck>(clientA, "whiteboard:lock_request", { whiteboardId, name: "Lock A" });
    expect(aAck.granted).toBe(true);

    const aDisplaced = onceEvent<LockState>(clientA, "whiteboard:lock_state");

    const bAck = await emitAck<LockAck>(clientB, "whiteboard:lock_takeover", { whiteboardId, name: "Lock B" });
    expect(bAck.granted).toBe(true);
    expect(bAck.state.holderUserId).toBe(userBId);

    const displacedState = await aDisplaced;
    expect(displacedState).toBeDefined();
    expect(displacedState?.holderUserId).toBe(userBId);
  });

  it("frees the lock and broadcasts holderUserId:null when the holder disconnects", async () => {
    clientA = await connectAsMember("token-a");
    clientB = await connectAsMember("token-b");
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bHeldState = onceEvent<LockState>(clientB, "whiteboard:lock_state");
    const aAck = await emitAck<LockAck>(clientA, "whiteboard:lock_request", { whiteboardId, name: "Lock A" });
    expect(aAck.granted).toBe(true);
    // Drain B's broadcast for the "held" state before disconnecting A, so the
    // next lock_state listener below can't race and catch this stale event
    // instead of the "freed" one triggered by the disconnect.
    await bHeldState;

    const bFreedState = onceEvent<LockState>(clientB, "whiteboard:lock_state");
    clientA.disconnect();
    clientA = null;

    const freed = await bFreedState;
    expect(freed).toBeDefined();
    expect(freed?.holderUserId).toBeNull();
  });

  it("a non-holder's lock_heartbeat does not change the holder", async () => {
    clientA = await connectAsMember("token-a");
    clientB = await connectAsMember("token-b");
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const aAck = await emitAck<LockAck>(clientA, "whiteboard:lock_request", { whiteboardId, name: "Lock A" });
    expect(aAck.granted).toBe(true);

    // B (non-holder) sends a heartbeat. It carries no ack; assert indirectly
    // by immediately re-requesting the lock as B — the holder must still be A.
    clientB.emit("whiteboard:lock_heartbeat", { whiteboardId });

    const bAck = await emitAck<LockAck>(clientB, "whiteboard:lock_request", { whiteboardId, name: "Lock B" });
    expect(bAck.granted).toBe(false);
    expect(bAck.state.holderUserId).toBe(userAId);
  });

  it("sends the current lock state to a socket joining after a lock is already held", async () => {
    clientA = await connectAsMember("token-a");
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);

    const aAck = await emitAck<LockAck>(clientA, "whiteboard:lock_request", { whiteboardId, name: "Lock A" });
    expect(aAck.granted).toBe(true);

    clientB = await connectAsMember("token-b");
    const bJoinState = onceEvent<LockState>(clientB, "whiteboard:lock_state");
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const state = await bJoinState;
    expect(state).toBeDefined();
    expect(state?.holderUserId).toBe(userAId);
  });
});
