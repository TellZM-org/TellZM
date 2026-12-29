/**
 * Spec 081 T059: when a person loses access, their open connections end at once, through the real
 * socket server and the services that take the access away. Everybody else stays connected.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../__tests__/setup.js";
import { getPort, setEditionPorts } from "../../edition/registry.js";
import { getRealtimeIo } from "../../lib/realtime-io-slot.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { closeAccount, deleteCompany } from "../../services/account/account-closure.service.js";
import { archiveUser } from "../../services/admin/user-archival.service.js";
import { createPasswordResetLink, resetPassword } from "../../services/auth/password-change.service.js";
import { deactivateWorkspaceMember, leaveWorkspace, removeWorkspaceMember } from "../../services/workspace.service.js";
import socketPlugin from "../socket.plugin.js";

let app: FastifyInstance;
let port = 0;
let world: TwoWorkspaceWorld;
const clients: ClientSocket[] = [];

beforeEach(async () => {
  // The token of these tests is the person's subject itself.
  setEditionPorts(
    {
      auth: {
        ...getPort("auth"),
        isConfigured: () => true,
        verifySessionToken: async (token: string) => ({ sub: token, sid: null, fva: null }),
        deleteIdentity: async () => undefined,
      },
    },
    "cloud",
  );
  world = await seedTwoWorkspaces();
  // The member of A is in B as well: losing A must not touch the connection to B.
  const role = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId: world.b.workspace.id, name: "Member" } },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: world.b.workspace.id, userId: world.a.member.id, role: "MEMBER", isActive: true, roleId: role.id },
  });

  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(socketPlugin);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  port = address.port;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  await app.close();
});

async function connect(clerkId: string, workspaceId: string): Promise<ClientSocket> {
  const client = ioClient(`http://127.0.0.1:${port}`, {
    auth: { token: clerkId },
    query: { workspaceId },
    reconnection: false,
    transports: ["websocket"],
  });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once("connect", resolve);
    client.once("connect_error", reject);
  });
  return client;
}

async function ended(client: ClientSocket): Promise<boolean> {
  const until = Date.now() + 3_000;
  while (client.connected && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
  return !client.connected;
}

async function membership(): Promise<{ workspaceId: string; memberId: string; userId: string; actorId: string }> {
  const workspaceId = world.a.workspace.id;
  const userId = world.a.member.id;
  const row = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId, userId } } });
  return { workspaceId, memberId: row.id, userId, actorId: world.a.owner.id };
}

describe("losing one workspace", () => {
  const ways: Record<string, () => Promise<unknown>> = {
    "switched off by an admin": async () => deactivateWorkspaceMember(prisma, await membership()),
    "removed by an admin": async () => removeWorkspaceMember(prisma, await membership()),
    "left by themselves": () => leaveWorkspace(prisma, world.a.workspace.id, world.a.member.id),
  };

  it.each(Object.entries(ways))("%s: both tabs on it end, the rest stays", async (_name, lose) => {
    const tabs = [
      await connect(world.a.member.clerkId, world.a.workspace.id),
      await connect(world.a.member.clerkId, world.a.workspace.id),
    ];
    const otherWorkspace = await connect(world.a.member.clerkId, world.b.workspace.id);
    const colleague = await connect(world.a.owner.clerkId, world.a.workspace.id);

    await lose();

    expect(await Promise.all(tabs.map(ended))).toEqual([true, true]);
    expect([otherWorkspace.connected, colleague.connected]).toEqual([true, true]);
    await expect(connect(world.a.member.clerkId, world.a.workspace.id)).rejects.toThrow("FORBIDDEN");
  });

  it("a person removed while they are connecting does not stay", async () => {
    // The answer at the door is still yes; the membership goes before the socket is in its rooms.
    const input = await membership();
    getRealtimeIo()?.use((_socket, next) => {
      removeWorkspaceMember(prisma, input).then(() => next(), next);
    });
    expect(await ended(await connect(world.a.member.clerkId, world.a.workspace.id))).toBe(true);
  });
});

describe("losing everything", () => {
  const ways: Record<string, () => Promise<unknown>> = {
    archived: () =>
      archiveUser(prisma, world.a.member.id, { reassignments: [] }, { id: world.a.owner.id, email: world.a.owner.email, name: null }, []),
    "closed their account": () => closeAccount(prisma, world.a.member.id, { confirmEmail: world.a.member.email }),
    "password reset by a link": async () => {
      const url = await createPasswordResetLink(prisma, { userId: world.a.member.id, createdById: null, validForMs: 60_000 });
      return resetPassword(prisma, null, { token: url.split("=").pop() ?? "", next: "plum-ladder-quiet-47", ipAddress: "203.0.113.7" });
    },
  };

  it.each(Object.entries(ways))("%s: every connection of the person ends, the others stay", async (_name, lose) => {
    const own = [
      await connect(world.a.member.clerkId, world.a.workspace.id),
      await connect(world.a.member.clerkId, world.b.workspace.id),
    ];
    const colleague = await connect(world.a.owner.clerkId, world.a.workspace.id);
    expect(await lose()).toHaveProperty("data");
    expect(await Promise.all(own.map(ended))).toEqual([true, true]);
    expect(colleague.connected).toBe(true);
  });

  it("a deleted company takes the connections to its workspaces with it", async () => {
    const inside = await connect(world.a.member.clerkId, world.a.workspace.id);
    const outside = await connect(world.b.owner.clerkId, world.b.workspace.id);
    const result = await deleteCompany(prisma, world.a.company.id, world.a.owner.id, { confirmSlug: world.a.company.slug });
    expect(result).toEqual({ data: { deleted: true } });
    expect(await ended(inside)).toBe(true);
    expect(outside.connected).toBe(true);
    await expect(connect(world.a.member.clerkId, world.a.workspace.id)).rejects.toThrow("FORBIDDEN");
  });
});
