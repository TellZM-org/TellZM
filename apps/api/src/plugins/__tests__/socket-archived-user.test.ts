/**
 * Final-fixes review, Fix 3 — Socket.io had no archived-user filtering at
 * all: the workspace-membership gate on connect ignored `isActive`, and the
 * `draft:typing` user load had no `deletedAt` filter. `archiveUser`
 * (services/admin/user-archival.service.ts) flips every WorkspaceMember row
 * to `isActive: false` without deleting it, so an archived user still had a
 * membership row that would satisfy the old `findUnique` gate.
 *
 * Boots the real plugin against a real HTTP server + a real socket.io-client
 * connection, mirroring auth-archived-user.test.ts's reasoning: asserting a
 * Prisma query shape would pass whether or not the plugin was ever fixed.
 *
 * `verifyToken` is mocked (same pattern as auth-archived-user.test.ts) so
 * the test can control `payload.sub` directly. Prior to 067, `payload.sub`
 * (Clerk's id) was used unresolved as `socket.data.userId`, which never
 * matched `WorkspaceMember.userId` (an internal `User.id` cuid) for a real
 * Clerk token. 067 fixed the mapping — the plugin now resolves
 * `payload.sub` to the internal `User.id` via `clerkId` before any
 * membership check — so this suite's mock hands back each test user's
 * `clerkId` (not their internal id), exercising the real handshake path
 * end to end.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_archived_user_suite";

let archived: string, active: string, workspaceId: string;
let app: FastifyInstance;
let port: number;
let client: ClientSocket | null = null;

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  
  archived = (
    await prisma.user.create({
      data: { clerkId: "user_sock_arch", email: "sockarch@example.com", name: "Gone" },
    })
  ).id;
  active = (
    await prisma.user.create({ data: { clerkId: "user_sock_live", email: "socklive@example.com", name: "Here" } })
  ).id;

  const ws = await prisma.workspace.create({
    data: { name: "Alpha", slug: "alpha-sock-arch", company: { create: { name: "Co", slug: "co-sock-arch" } } },
  });
  workspaceId = ws.id;

  // isActive: false — exactly what archiveUser leaves behind. The row is
  // never deleted, only deactivated.
  await prisma.workspaceMember.create({ data: { workspaceId, userId: archived, isActive: false } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: active, isActive: true } });

  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(socketPlugin);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
});

afterEach(async () => {
  client?.disconnect();
  client = null;
  await app.close();
});

// A server-side `socket.disconnect()` (the membership-gate refusal) happens
// asynchronously, after a DB round-trip — so the client's "connect" event
// (fired at the transport handshake) always lands *before* the app-level
// refusal, regardless of whether the gate rejects. Racing on the first
// event would make this test pass by accident. Instead: wait out a settle
// window for an explicit "disconnect"/"connect_error", and if neither
// fires, resolve from the client's final `.connected` state.
function connectAs(sub: string): Promise<{ ok: boolean }> {
    return new Promise((resolve) => {
    client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: sub },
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
      resolve({ ok });
    };
    const timer = setTimeout(() => settle(client?.connected === true), 800);
    client.on("disconnect", () => settle(false));
    client.on("connect_error", () => settle(false));
  });
}

describe("Socket.io refuses an archived user's connection", () => {
  it("disconnects a socket whose workspace membership is isActive: false (archived)", async () => {
    const result = await connectAs("user_sock_arch");
    expect(result.ok).toBe(false);
  });

  it("still admits a socket whose workspace membership is isActive: true", async () => {
    const result = await connectAs("user_sock_live");
    expect(result.ok).toBe(true);
  });
});
