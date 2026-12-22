/**
 * Spec 081 T114 — local session sockets end when the session row ends; policy at handshake.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import { communityAuth } from "../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../edition/registry.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { createSession, endOtherSessions } from "../../services/auth/session.service.js";
import { disconnectLocalSessionSockets, sweepStaleLocalSessionSockets } from "../../services/auth/session-cutoff.service.js";
import { issueSessionToken } from "../../services/auth/session-token.js";
import { __resetPolicyExistsCacheForTests } from "../../services/policy/policy-gate.service.js";
import socketPlugin from "../socket.plugin.js";

const SECRET = "test-auth-secret-at-least-32-characters-long";
let app: FastifyInstance;
let port = 0;
let world: TwoWorkspaceWorld;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  resetEditionForTests();
  __resetPolicyExistsCacheForTests();
  setEditionPorts({ auth: communityAuth }, "community");
  world = await seedTwoWorkspaces();
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", null as never);
  await app.register(socketPlugin, { localSessionSweepMs: 60_000_000 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  port = address.port;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  await app.close();
});

function bearer(sessionId: string, clerkId: string, secondFactorAt: Date | null): string {
  return issueSessionToken({
    sub: clerkId,
    sid: sessionId,
    firstFactorAt: new Date(),
    secondFactorAt,
  }).token;
}

async function connect(token: string, workspaceId: string): Promise<ClientSocket> {
  const client = ioClient(`http://127.0.0.1:${port}`, {
    auth: { token },
    query: { workspaceId },
    reconnection: false,
    transports: ["websocket"],
  });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once("connect", resolve);
    client.once("connect_error", (err: Error) => reject(err));
  });
  return client;
}

async function ended(client: ClientSocket): Promise<boolean> {
  const until = Date.now() + 3_000;
  while (client.connected && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
  return !client.connected;
}

describe("local session socket cutoff", () => {
  it("ending other sessions disconnects those sockets but not the kept session", async () => {
    const { id: userId, clerkId } = world.a.member;
    const workspaceId = world.a.workspace.id;
    const keep = await createSession(prisma, { userId, secondFactorAt: new Date(), userAgent: null, ipAddress: null });
    const other = await createSession(prisma, { userId, secondFactorAt: new Date(), userAgent: null, ipAddress: null });
    const keptSocket = await connect(bearer(keep.sessionId, clerkId, new Date()), workspaceId);
    const otherSocket = await connect(bearer(other.sessionId, clerkId, new Date()), workspaceId);

    const endedIds = await endOtherSessions(prisma, userId, keep.sessionId, "password_change");
    await disconnectLocalSessionSockets(endedIds);

    expect(await ended(otherSocket)).toBe(true);
    expect(keptSocket.connected).toBe(true);
  });

  it("the sweep ends the connection of a session that ended somewhere else, and leaves the others", async () => {
    const { id: userId, clerkId } = world.a.member;
    const [gone, kept] = await Promise.all(
      [0, 1].map(async () => {
        const session = await createSession(prisma, { userId, secondFactorAt: null, userAgent: null, ipAddress: null });
        return { session, client: await connect(bearer(session.sessionId, clerkId, null), world.a.workspace.id) };
      }),
    );
    await prisma.localSession.update({ where: { id: gone!.session.sessionId }, data: { endedAt: new Date() } });
    await sweepStaleLocalSessionSockets({ prisma, log: console });
    expect(await ended(gone!.client)).toBe(true);
    expect(kept!.client.connected).toBe(true);
  });

  it("answers UNAVAILABLE, and goes on, when the session cannot be looked up", async () => {
    const { id: userId, clerkId } = world.a.member;
    const session = await createSession(prisma, { userId, secondFactorAt: null, userAgent: null, ipAddress: null });
    const token = bearer(session.sessionId, clerkId, null);
    const lookup = vi.spyOn(prisma.localSession, "findFirst").mockRejectedValue(new Error("database gone"));
    const lookupUnique = vi.spyOn(prisma.localSession, "findUnique").mockRejectedValue(new Error("database gone"));
    await expect(connect(token, world.a.workspace.id)).rejects.toThrow("UNAVAILABLE");
    lookup.mockRestore();
    lookupUnique.mockRestore();
    expect((await connect(token, world.a.workspace.id)).connected).toBe(true);
  });

  it("refuses the handshake when two-step is required and the token has no second factor", async () => {
    __resetPolicyExistsCacheForTests();
    await prisma.companyAuthPolicy.upsert({
      where: { companyId: world.a.company.id },
      create: { companyId: world.a.company.id, mfaMode: "enforce", ssoMode: "off" },
      update: { mfaMode: "enforce", ssoMode: "off" },
    });
    const session = await createSession(prisma, {
      userId: world.a.member.id,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: null,
    });
    const token = bearer(session.sessionId, world.a.member.clerkId, null);
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      query: { workspaceId: world.a.workspace.id },
      reconnection: false,
      transports: ["websocket"],
    });
    clients.push(client);
    const message = await new Promise<string>((resolve) => {
      client.once("connect_error", (err: Error) => resolve(err.message));
      client.once("connect", () => resolve("connected"));
    });
    expect(message).toBe("UNAUTHORIZED");
  });
});
