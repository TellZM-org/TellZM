/**
 * Feature 068 US1 — drawio co-edit patch relay over the per-board
 * `whiteboard:{id}` Socket.io room.
 *
 * Boots the real plugin against a real HTTP server + real socket.io-client
 * connections (mirrors socket-whiteboard-room.test.ts). `verifyToken` is
 * mocked to hand back a real user's clerkId; 067 resolves it to the internal
 * User.id before any room/relay logic runs, so `actorId` on the relayed patch
 * is asserted to be that internal id.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_whiteboard_patch_suite";

let app: FastifyInstance;
let port: number;
let internalId: string;
let workspaceId: string;
let whiteboardId: string;
let clientA: ClientSocket | null = null;
let clientB: ClientSocket | null = null;
let clientC: ClientSocket | null = null;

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
      data: { clerkId: "user_patch", email: "patch@example.com", name: "Patch Member" },
    })
  ).id;

  const ws = await prisma.workspace.create({
    data: { name: "PatchWs", slug: "patch-ws", company: { create: { name: "PatchCo", slug: "patch-co" } } },
  });
  workspaceId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: internalId, isActive: true } });

  const wb = await prisma.whiteboard.create({
    data: { workspaceId, kind: "diagram", title: "Diagram", ownerId: internalId },
  });
  whiteboardId = wb.id;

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
  clientC?.disconnect();
  clientA = clientB = clientC = null;
  await app.close();
});

function connectAsMember(): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: "user_patch" },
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

describe("Socket.io drawio_patch relay", () => {
  it("relays a patch to other board members, stamped with actorId, excluding the sender", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bReceived = onceEvent<{
      whiteboardId: string;
      actorId: string;
      patch: unknown;
      checksum: string;
      seq: number;
    }>(clientB, "whiteboard:drawio_patch");
    const aEcho = onceEvent(clientA, "whiteboard:drawio_patch");

    clientA.emit("whiteboard:drawio_patch", {
      whiteboardId,
      patch: { u: [{ id: "n1" }] },
      checksum: "chk-1",
      seq: 7,
    });

    const [received, ownEcho] = await Promise.all([bReceived, aEcho]);

    expect(received).toBeDefined();
    expect(received?.whiteboardId).toBe(whiteboardId);
    expect(received?.actorId).toBe(internalId);
    expect(received?.patch).toEqual({ u: [{ id: "n1" }] });
    expect(received?.checksum).toBe("chk-1");
    expect(received?.seq).toBe(7);

    // Never-emit-to-sender: A must not receive its own patch back.
    expect(ownEcho).toBeUndefined();
  });

  it("says which open editor a patch comes from, and takes nothing but a short text for it", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();
    await Promise.all([joinBoard(clientA, whiteboardId), joinBoard(clientB, whiteboardId)]);
    const ids: unknown[] = [];
    for (const clientId of ["tab-1", "x".repeat(500), { a: 1 }]) {
      const received = onceEvent<{ clientId?: unknown }>(clientB, "whiteboard:drawio_patch");
      clientA.emit("whiteboard:drawio_patch", { whiteboardId, patch: {}, checksum: "c", clientId, seq: 1 });
      ids.push((await received)?.clientId);
    }
    expect(ids).toEqual(["tab-1", "x".repeat(64), undefined]);
  });

  it("does not relay a patch for a board the sender never joined", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();
    // B joins; A never joins.
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bReceived = onceEvent(clientB, "whiteboard:drawio_patch", 500);
    clientA.emit("whiteboard:drawio_patch", { whiteboardId, patch: {}, checksum: "x", seq: 1 });

    expect(await bReceived).toBeUndefined();
  });

  it("does not deliver a patch to a socket that is not in the board room", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();
    clientC = await connectAsMember(); // never joins the board
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const cReceived = onceEvent(clientC, "whiteboard:drawio_patch", 500);
    const bReceived = onceEvent(clientB, "whiteboard:drawio_patch");

    clientA.emit("whiteboard:drawio_patch", { whiteboardId, patch: { u: [] }, checksum: "y", seq: 2 });

    // B (in the room) gets it; C (not in the room) does not.
    expect(await bReceived).toBeDefined();
    expect(await cReceived).toBeUndefined();
  });

  it("relays a resync request to other board members, excluding the sender", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();
    expect(await joinBoard(clientA, whiteboardId)).toBe(true);
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bReceived = onceEvent<{ whiteboardId: string; reason: string }>(clientB, "whiteboard:drawio_resync");
    const aEcho = onceEvent(clientA, "whiteboard:drawio_resync");

    clientA.emit("whiteboard:drawio_resync", { whiteboardId, reason: "mcp_edit" });

    const [received, ownEcho] = await Promise.all([bReceived, aEcho]);
    expect(received).toBeDefined();
    expect(received?.whiteboardId).toBe(whiteboardId);
    expect(received?.reason).toBe("mcp_edit");
    expect(ownEcho).toBeUndefined();
  });

  it("does not relay a resync for a board the sender never joined", async () => {
    clientA = await connectAsMember();
    clientB = await connectAsMember();
    expect(await joinBoard(clientB, whiteboardId)).toBe(true);

    const bReceived = onceEvent(clientB, "whiteboard:drawio_resync", 500);
    clientA.emit("whiteboard:drawio_resync", { whiteboardId, reason: "checksum_mismatch" });

    expect(await bReceived).toBeUndefined();
  });
});
