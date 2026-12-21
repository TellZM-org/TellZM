/**
 * 067 — the socket auth middleware must resolve Clerk's payload.sub (a
 * "user_..." subject) to our internal User.id before any membership check.
 * Boots the real plugin + a real socket.io-client, mocking verifyToken so we
 * control the subject id, exactly like socket-archived-user.test.ts.
 *
 * `connect()` mirrors socket-archived-user.test.ts's `connectAs()` settle-
 * window pattern rather than resolving on the bare client "connect" event.
 * The transport-level "connect" fires the instant `io.use()` calls `next()`
 * with no error — BEFORE the async "connection" handler's workspace-
 * membership DB check runs. Resolving on that event alone would make the
 * "maps a member" case pass even against a completely unfixed plugin (proven
 * during 067's RED phase — see the report), because the socket briefly
 * "connects" regardless of whether the resolved id is right, only to be
 * disconnected microseconds later by the membership check. Waiting out a
 * settle window and asserting the FINAL connected state is what actually
 * exercises the mapping this file is named for.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";

process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_auth_mapping";

let app: FastifyInstance;
let port: number;
let client: ClientSocket | null = null;
let internalId: string;
let workspaceId: string;

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  
  internalId = (
    await prisma.user.create({
      data: { clerkId: "user_map_ok", email: "map@example.com", name: "Mapped" },
    })
  ).id;
  const ws = await prisma.workspace.create({
    data: { name: "MapWs", slug: "map-ws", company: { create: { name: "MapCo", slug: "map-co" } } },
  });
  workspaceId = ws.id;
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: internalId, isActive: true },
  });

  app = Fastify();
  // dbPlugin is not registered here; the plugin reads fastify.prisma lazily in
  // the connection handler, so decorate it directly for the test.
  app.decorate("prisma", prisma);
  await app.register(socketPlugin);
  await app.listen({ port: 0 });
  port = (app.server.address() as { port: number }).port;
});

afterEach(async () => {
  client?.disconnect();
  client = null;
  await app.close();
});

// Waits out a settle window and resolves with the FINAL connected state,
// rather than resolving on the first "connect" event — see file header.
function connect(): Promise<{ ok: boolean }> {
  return new Promise((resolve) => {
    client = ioClient(`http://localhost:${port}`, {
      auth: { token: "any" },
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

describe("socket auth id-mapping", () => {
  it("maps a Clerk subject to the internal user and connects a member", async () => {
    verifySessionTokenMock.mockImplementation(async () => ({ sub: "user_map_ok", sid: null, fva: null }));
    const result = await connect();
    expect(result.ok).toBe(true);
  });

  it("rejects a subject with no matching user", async () => {
    verifySessionTokenMock.mockImplementation(async () => ({ sub: "user_unknown", sid: null, fva: null }));
    const result = await connect();
    expect(result.ok).toBe(false);
  });
});
