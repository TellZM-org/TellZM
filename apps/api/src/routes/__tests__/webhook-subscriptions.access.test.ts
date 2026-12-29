/**
 * Spec 078 T224 — webhook-subscription routes need a WRITE-access connection
 * and the assistant server's access gate.
 *
 * Owner decision 2026-12-13: a connection needs write access to create or
 * delete a subscription. The n8n package's existing connections hold read
 * scopes only, so the refusal must say they have to reconnect.
 *
 * Cases:
 *   A1 — a read-only connection is refused 403 INSUFFICIENT_SCOPE on POST,
 *        with a message that tells the operator to reconnect (the n8n Axon
 *        node's stored token was granted read scopes only);
 *   A2 — a connection holding any `.write` scope passes the access gate
 *        (control for A1);
 *   A3 — a workspace with MCP switched off is refused 403
 *        MCP_DISABLED_WORKSPACE (the same gate the assistant server applies
 *        via assertMcpAccess);
 *   A4 — a member whose role lacks `use_mcp_tools` is refused 403
 *        MCP_DISABLED_ROLE;
 *   A5 — a connection whose `webhook_subscriptions` entry was revoked by the
 *        workspace admin is refused 403 FORBIDDEN;
 *   A6 — DELETE needs write access too.
 *
 * Harness: bare Fastify, real prisma, real route (same as the gate suite).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const ENCRYPTION_KEY = "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8";
process.env["ENCRYPTION_KEY"] ??= ENCRYPTION_KEY;

import { prisma } from "../../__tests__/setup.js";
import webhookSubscriptionsRoute from "../../routes/webhook-subscriptions.route.js";
import { hashToken } from "../../services/oauth.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;

type Seed = {
  accessToken: string;
  workspaceId: string;
};

async function seedConnection(opts: { scopes: string[]; useMcpCapability: boolean; mcpEnabled?: boolean; revokedTools?: string[] }): Promise<Seed> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_ws_acc_${s}`, email: `ws-acc-${s}@local`, name: "Webhook Access" },
  });
  const ws = await prisma.workspace.create({
    data: {
      name: `WS ws acc ${s}`,
      slug: `ws-ws-acc-${s}`,
      mcpEnabled: opts.mcpEnabled ?? true,
      company: { create: { name: `Co ${s}`, slug: `co-ws-acc-${s}` } },
    },
  });
  const role = await prisma.workspaceRole.create({
    data: { workspaceId: ws.id, name: `R ${s}`, capabilities: { use_mcp_tools: opts.useMcpCapability } },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: ws.id, userId: user.id, role: "MEMBER", isActive: true, roleId: role.id },
  });
  const client = await prisma.oAuthClient.create({
    data: {
      name: "n8n",
      vendor: "n8n",
      clientId: `client_ws_acc_${s}`,
      redirectUris: ["https://example.com/cb"],
    },
  });
  const accessToken = `ax_ws_acc_${s}_${Date.now()}`;
  await prisma.assistantConnection.create({
    data: {
      userId: user.id,
      workspaceId: ws.id,
      oauthClientId: client.id,
      scopes: opts.scopes,
      revokedTools: opts.revokedTools ?? undefined,
      accessTokenHash: hashToken(accessToken),
      refreshTokenHash: hashToken(`rx_${accessToken}`),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
    },
  });
  return { accessToken, workspaceId: ws.id };
}

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(webhookSubscriptionsRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await prisma.workspace.deleteMany({ where: { slug: { startsWith: "ws-ws-acc-" } } });
  await prisma.company.deleteMany({ where: { slug: { startsWith: "co-ws-acc-" } } });
});

describe("webhook-subscription access gate (T224)", () => {
  it("A1: a read-only connection is refused 403 INSUFFICIENT_SCOPE and told to reconnect", async () => {
    const seed = await seedConnection({ scopes: ["tasks.read"], useMcpCapability: true });

    const res = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: { authorization: `Bearer ${seed.accessToken}` },
      payload: { url: "https://hooks.example.net/sink", eventType: "task.created" },
    });

    expect(res.statusCode).toBe(403);
    const body = res.json() as { success: boolean; error: { code: string; message: string } };
    expect(body.error.code).toBe("INSUFFICIENT_SCOPE");
    expect(body.error.message).toMatch(/read scopes only/i);
    expect(body.error.message).toMatch(/reconnect/i);
    expect(await prisma.webhookEndpoint.count({ where: { workspaceId: seed.workspaceId } })).toBe(0);
  });

  it("A2: a connection with a write scope passes the gate", async () => {
    const seed = await seedConnection({ scopes: ["tasks.read", "tasks.write"], useMcpCapability: true });

    const res = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: { authorization: `Bearer ${seed.accessToken}` },
      payload: { url: "https://hooks.example.net/sink", eventType: "task.created" },
    });

    expect(res.statusCode).toBe(201);
    expect(await prisma.webhookEndpoint.count({ where: { workspaceId: seed.workspaceId } })).toBe(1);
  });

  it("A7: a deactivated member's connection is refused and creates nothing", async () => {
    const seed = await seedConnection({ scopes: ["tasks.write"], useMcpCapability: true });
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: seed.workspaceId },
      data: { isActive: false, deactivatedAt: new Date() },
    });

    const res = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: { authorization: `Bearer ${seed.accessToken}` },
      payload: { url: "https://hooks.example.net/sink", eventType: "task.created" },
    });

    expect(res.statusCode).toBe(403);
    expect(await prisma.webhookEndpoint.count({ where: { workspaceId: seed.workspaceId } })).toBe(0);
  });

  it("A3: MCP switched off for the workspace → 403 MCP_DISABLED_WORKSPACE", async () => {
    const seed = await seedConnection({ scopes: ["tasks.write"], useMcpCapability: true, mcpEnabled: false });

    const res = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: { authorization: `Bearer ${seed.accessToken}` },
      payload: { url: "https://hooks.example.net/sink", eventType: "task.created" },
    });

    expect(res.statusCode).toBe(403);
    expect((res.json() as { error: { code: string } }).error.code).toBe("MCP_DISABLED_WORKSPACE");
  });

  it("A4: a role without use_mcp_tools → 403 MCP_DISABLED_ROLE", async () => {
    const seed = await seedConnection({ scopes: ["tasks.write"], useMcpCapability: false });

    const res = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: { authorization: `Bearer ${seed.accessToken}` },
      payload: { url: "https://hooks.example.net/sink", eventType: "task.created" },
    });

    expect(res.statusCode).toBe(403);
    expect((res.json() as { error: { code: string } }).error.code).toBe("MCP_DISABLED_ROLE");
  });

  it("A5: a revoked tool entry → 403 FORBIDDEN", async () => {
    const seed = await seedConnection({
      scopes: ["tasks.write"],
      useMcpCapability: true,
      revokedTools: ["webhook_subscriptions"],
    });

    const res = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: { authorization: `Bearer ${seed.accessToken}` },
      payload: { url: "https://hooks.example.net/sink", eventType: "task.created" },
    });

    expect(res.statusCode).toBe(403);
    expect((res.json() as { error: { code: string } }).error.code).toBe("FORBIDDEN");
  });

  it("A6: DELETE needs write access too", async () => {
    const seed = await seedConnection({ scopes: ["tasks.read"], useMcpCapability: true });
    const conn = await prisma.assistantConnection.findFirstOrThrow({
      where: { accessTokenHash: hashToken(seed.accessToken) },
    });
    const ep = await prisma.webhookEndpoint.create({
      data: {
        workspaceId: seed.workspaceId,
        name: "n8n: task.created",
        secret: "wbk_seed",
        url: "https://hooks.example.net/sink",
        events: ["task.created"],
        isInbound: false,
        isActive: true,
        subscriptionEventType: "task.created",
      },
    });

    const res = await app.inject({
      method: "DELETE",
      url: `/webhook-subscriptions/${ep.id}`,
      headers: { authorization: `Bearer ${seed.accessToken}` },
    });

    expect(res.statusCode).toBe(403);
    expect((res.json() as { error: { code: string } }).error.code).toBe("INSUFFICIENT_SCOPE");
    expect(
      await prisma.webhookEndpoint.count({ where: { id: ep.id, workspaceId: conn.workspaceId } }),
    ).toBe(1);
  });

  it("only the person who made a subscription, or somebody with the right to integrations, deletes it (spec 088)", async () => {
    const seed = await seedConnection({ scopes: ["tasks.write"], useMcpCapability: true });
    const { userId, roleId } = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: seed.workspaceId } });
    const other = await prisma.user.create({ data: { clerkId: `c_ws_other_${sfx()}`, email: `${sfx()}@local`, name: "Other" } });
    const subscriptionOf = async (createdById: string | null) =>
      (
        await prisma.webhookEndpoint.create({
          data: { workspaceId: seed.workspaceId, createdById, name: "S", secret: "s", events: [], isInbound: false, subscriptionEventType: "task.created" },
        })
      ).id;
    const remove = (id: string) =>
      app.inject({ method: "DELETE", url: `/webhook-subscriptions/${id}`, headers: { authorization: `Bearer ${seed.accessToken}` } });

    for (const foreign of [await subscriptionOf(other.id), await subscriptionOf(null)]) {
      const refused = await remove(foreign);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
      expect(await prisma.webhookEndpoint.count({ where: { id: foreign } })).toBe(1);
    }
    expect((await remove(await subscriptionOf(userId))).statusCode).toBeLessThan(300);

    await prisma.workspaceRole.update({ where: { id: roleId! }, data: { capabilities: { use_mcp_tools: true, manage_integrations: true } } });
    expect((await remove(await subscriptionOf(other.id))).statusCode).toBeLessThan(300);
  });
});
