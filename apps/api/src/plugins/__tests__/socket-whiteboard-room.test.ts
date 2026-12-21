/**
 * Feature 066 Phase 1, Task 2 — per-board `whiteboard:{id}` Socket.io rooms
 * and an ephemeral cursor-presence relay.
 *
 * Boots the real plugin against a real HTTP server + real socket.io-client
 * connections, mirroring socket-archived-user.test.ts / socket-auth-mapping.test.ts:
 * `verifyToken` is mocked to hand back a real user's clerkId (067 resolves
 * clerkId -> internal User.id before any room/membership logic runs), so this
 * exercises the actual handshake -> connection -> room-join path end to end
 * rather than asserting a Prisma query shape in isolation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_whiteboard_room_suite";

let app: FastifyInstance;
let port: number;
let internalId: string;
let workspaceId: string;
let whiteboardId: string;
let otherWorkspaceId: string;
let otherWhiteboardId: string;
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
    
  internalId = (
    await prisma.user.create({
      data: { clerkId: "user_wb", email: "wb@example.com", name: "Board Member" },
    })
  ).id;

  const ws = await prisma.workspace.create({
    data: { name: "WbWs", slug: "wb-ws", company: { create: { name: "WbCo", slug: "wb-co" } } },
  });
  workspaceId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: internalId, isActive: true } });

  const wb = await prisma.whiteboard.create({
    data: { workspaceId, kind: "whiteboard", title: "T", ownerId: internalId },
  });
  whiteboardId = wb.id;

  // A board that lives in a different workspace, to exercise the
  // cross-workspace-reject path. The connecting socket never joins this
  // workspace's room, so the `{ id, workspaceId }` gate in the join handler
  // should refuse it regardless of whether the user has any relationship to it.
  const otherWs = await prisma.workspace.create({
    data: { name: "OtherWs", slug: "wb-other-ws", company: { create: { name: "OtherCo", slug: "wb-other-co" } } },
  });
  otherWorkspaceId = otherWs.id;
  const otherWb = await prisma.whiteboard.create({
    data: { workspaceId: otherWorkspaceId, kind: "whiteboard", title: "Other", ownerId: internalId },
  });
  otherWhiteboardId = otherWb.id;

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

// Mirrors socket-archived-user.test.ts's settle-window reasoning: the
// transport-level "connect" event fires before the async connection handler's
// workspace-membership DB check completes, so resolving on it alone would
// race. Wait out a settle window and resolve from the client's final
// `.connected` state.
function connectAsMember(): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: "user_wb" },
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

function onceEvent<T>(client: ClientSocket, event: string, timeoutMs = 1000): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    client.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe("Socket.io whiteboard room join/leave + presence relay", () => {
  it("acks true when a member socket joins a board in its own workspace", async () => {
    clientA = await connectAsMember();
    const ok = await joinBoard(clientA, whiteboardId);
    expect(ok).toBe(true);
  });

  it("acks false when joining a board that belongs to a different workspace", async () => {
    clientA = await connectAsMember();
    const ok = await joinBoard(clientA, otherWhiteboardId);
    expect(ok).toBe(false);
  });

  it("relays presence to other board members, not the sender", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();

    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bReceived = onceEvent<{
      whiteboardId: string;
      userId: string;
      x: number;
      y: number;
      selectedIds: string[];
    }>(clientB, "whiteboard:presence");
    const aReceivedOwn = onceEvent(clientA, "whiteboard:presence");

    clientA.emit("whiteboard:presence", {
      whiteboardId,
      x: 12,
      y: 34,
      selectedIds: ["shape-1"],
      name: "Board Member",
      color: "#ff0000",
    });

    const [received, ownEcho] = await Promise.all([bReceived, aReceivedOwn]);

    expect(received).toBeDefined();
    expect(received?.whiteboardId).toBe(whiteboardId);
    expect(received?.userId).toBe(internalId);
    expect(received?.x).toBe(12);
    expect(received?.y).toBe(34);
    expect(received?.selectedIds).toEqual(["shape-1"]);

    // Never-emit-to-sender: A must not receive its own presence broadcast.
    expect(ownEcho).toBeUndefined();
  });

  it("does not relay presence for a board the sender never joined", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();

    // B joins wb1, A never joins it.
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bReceived = onceEvent(clientB, "whiteboard:presence", 500);
    clientA.emit("whiteboard:presence", { whiteboardId, x: 1, y: 2, selectedIds: [] });

    expect(await bReceived).toBeUndefined();
  });

  it("emits presence_left to other board members when a joined socket disconnects", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();

    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bLeftEvent = onceEvent<{ whiteboardId: string; userId: string }>(clientB, "whiteboard:presence_left");
    clientA.disconnect();

    const left = await bLeftEvent;
    expect(left).toBeDefined();
    expect(left?.whiteboardId).toBe(whiteboardId);
    expect(left?.userId).toBe(internalId);
  });

  it("asks existing board members to re-announce presence when a new member joins", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();

    // A joins first, alone — nothing to receive yet.
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);

    const aPresenceRequest = onceEvent<{ whiteboardId: string }>(clientA, "whiteboard:presence_request");

    // B joins after A. The server should ask A (the existing member) to
    // re-announce itself so B — a sequential joiner — can learn A is present,
    // even though A's one presence ping may have already happened while it
    // was alone in the room.
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const req = await aPresenceRequest;
    expect(req).toBeDefined();
    expect(req?.whiteboardId).toBe(whiteboardId);
  });

  it("emits presence_left to other board members on an explicit whiteboard:leave", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();

    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bLeftEvent = onceEvent<{ whiteboardId: string; userId: string }>(clientB, "whiteboard:presence_left");
    clientA.emit("whiteboard:leave", { whiteboardId });

    const left = await bLeftEvent;
    expect(left).toBeDefined();
    expect(left?.whiteboardId).toBe(whiteboardId);
    expect(left?.userId).toBe(internalId);
  });
});
