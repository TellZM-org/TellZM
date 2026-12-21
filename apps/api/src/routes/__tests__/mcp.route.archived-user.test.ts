/**
 * Final-fixes review, Fix 1(b) — archiving a user did not revoke MCP access
 * at all. `auth.plugin.ts` bypasses Clerk bearer auth entirely for the
 * `mcp.tellzm.com` host, so the REST-surface archived-user check never runs
 * here; the only gate is inside this route. The default request path (no
 * `X-Tellzm-Workspace-Slug` header) resolves the workspace by
 * `connection.workspaceId` alone with no active-membership check — the
 * `connectedUser` lookup this test targets is the *only* place on that path
 * that can catch an archived user.
 *
 * Boots the real route (not a mocked handler) so this proves the HTTP
 * behavior, matching the pattern in
 * src/plugins/__tests__/auth-archived-user.test.ts.
 */
import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import mcpRoute from "../mcp.route.js";
import { hashToken } from "../../services/oauth.service.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

let archivedToken: string, activeToken: string, workspaceId: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(mcpRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.assistantConnection.deleteMany({});
  await prisma.oAuthClient.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.systemSettings.deleteMany({ where: { key: "plan_limits" } });

  const archived = await prisma.user.create({
    data: { clerkId: "user_mcp_arch", email: "mcparch@example.com", name: "Gone", deletedAt: new Date() },
  });
  const active = await prisma.user.create({
    data: { clerkId: "user_mcp_live", email: "mcplive@example.com", name: "Here" },
  });

  const ws = await prisma.workspace.create({
    data: { name: "Alpha", slug: "alpha-mcp-arch", company: { create: { name: "Co", slug: "co-mcp-arch" } } },
  });
  workspaceId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: archived.id, isActive: false } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: active.id, isActive: true } });

  const client = await prisma.oAuthClient.create({
    data: { name: "Claude", vendor: "anthropic", clientId: "client_mcp_arch", redirectUris: ["https://example.com/cb"] },
  });

  archivedToken = "ax_mcp_arch_token";
  activeToken = "ax_mcp_live_token";

  await prisma.assistantConnection.create({
    data: {
      userId: archived.id,
      workspaceId,
      oauthClientId: client.id,
      scopes: ["tasks.read"],
      accessTokenHash: hashToken(archivedToken),
      refreshTokenHash: hashToken("rx_mcp_arch_token"),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      // Not revoked — this is the "revocation didn't land" case: the
      // resolveConnectionByAccessToken() revokedAt filter alone must not be
      // relied on as the only guard.
      revokedAt: null,
    },
  });
  await prisma.assistantConnection.create({
    data: {
      userId: active.id,
      workspaceId,
      oauthClientId: client.id,
      scopes: ["tasks.read"],
      accessTokenHash: hashToken(activeToken),
      refreshTokenHash: hashToken("rx_mcp_live_token"),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
    },
  });
});

describe("MCP JSON-RPC endpoint refuses an archived user on the default (no-slug) path", () => {
  it("returns 401 for a connection whose user is archived", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { authorization: `Bearer ${archivedToken}`, "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(res.statusCode).toBe(401);
  });

  it("does not reach the same refusal for an active user's connection", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { authorization: `Bearer ${activeToken}`, "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(res.statusCode).not.toBe(401);
  });
});
