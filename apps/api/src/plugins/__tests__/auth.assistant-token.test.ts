/**
 * Spec 078 T068 — confine assistant (`ax_` MCP OAuth) access tokens to the
 * assistant surface and the integration routes built for it.
 *
 * Before T068, the `ax_` branch of auth.plugin.ts accepted the token on EVERY
 * ordinary REST route (setting request.user from the connection, scopes
 * unchecked, workspace policy only applied when the caller volunteered an
 * X-Tellzm-Workspace-Slug header). So a token issued to a scoped assistant
 * bound to one workspace could call any route in any workspace its user
 * belongs to.
 *
 * After T068 the branch only admits the token on the webhook-subscription
 * routes the n8n AxonTrigger node calls (feature 060) — everything else
 * answers 403 ASSISTANT_TOKEN_NOT_ALLOWED, an invalid token keeps 401, an
 * unmatched route keeps Fastify's 404, and ASSISTANT_TOKEN_REST=allow
 * restores the old behaviour for one release.
 *
 * Harness: mirrors auth.mcp-host.test.ts / auth-archived-user.test.ts — bare
 * `Fastify()`, real `prisma` (from __tests__/setup.js), a real ioredis handle
 * on REDIS_URL, and the REAL auth plugin. The two route modules that matter
 * are registered for real (webhook-subscriptions — the allow-listed target;
 * mcp-whoami — the assistant surface control). The ordinary REST route is a
 * stub at the same method+pattern as projects.route.ts's
 * GET /workspaces/:workspaceId/projects (the real module pulls in far more
 * of the API than this file needs); a 200 `{ leaked: true }` body stands in
 * for "the auth plugin let the request through to a route handler". The
 * Clerk-session control stubs @clerk/backend's verifyToken, the same way
 * auth-archived-user.test.ts does.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import authPlugin from "../auth.plugin.js";
import webhookSubscriptionsRoute from "../../routes/webhook-subscriptions.route.js";
import mcpWhoamiRoute from "../../routes/mcp-whoami.route.js";
import { hashToken } from "../../services/oauth.service.js";

// The Clerk-session control path verifies a real Clerk token, which a unit
// test cannot mint. Stub only the verification — everything the control
// asserts lives downstream of it.

process.env["CLERK_SECRET_KEY"] ??= "sk_test_auth_assistant_token_suite";
// Creating a subscription stores its secret encrypted (spec 078 T213) and
// answers 500 CONFIG_ERROR without the platform key, so the suite needs one.
process.env["ENCRYPTION_KEY"] ??= "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

const CLERK_ID = "user_ax_confine";
const WORKSPACE_SLUG = "confine-ws";

let accessToken: string;
let workspaceId: string;
let userId: string;

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(authPlugin);
  // The allow-listed integration route (feature 060, n8n AxonTrigger).
  await app.register(webhookSubscriptionsRoute);
  // The assistant surface (public /mcp/ prefix — resolves the token itself).
  await app.register(mcpWhoamiRoute);
  // Ordinary REST route — real pattern, stubbed handler (see file comment).
  app.get("/workspaces/:workspaceId/projects", async (request) => {
    const u = (request as unknown as { user: { id: string } | null }).user;
    return { leaked: true, userId: u?.id ?? null };
  });
  await app.ready();
  return app;
}

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
});

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  // setup.js truncates the DB and flushes Redis before every test — but its
  // fixed table list does not include the OAuth/MCP tables, so clear those
  // explicitly (same pattern as the other MCP test files).
  delete process.env["ASSISTANT_TOKEN_REST"];
    await prisma.assistantConnection.deleteMany({});
  await prisma.oAuthClient.deleteMany({});
  await prisma.webhookEndpoint.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  const user = await prisma.user.create({
    data: { clerkId: CLERK_ID, email: "axconfine@example.com", name: "Ax Confine" },
  });
  userId = user.id;
  const ws = await prisma.workspace.create({
    data: {
      name: "Confine WS",
      slug: WORKSPACE_SLUG,
      company: { create: { name: "Confine Co", slug: "confine-co" } },
    },
  });
  workspaceId = ws.id;
  // The webhook-subscription routes also ask for the role's MCP capability (T224).
  const role = await prisma.workspaceRole.create({
    data: { workspaceId, name: "Confine role", capabilities: { use_mcp_tools: true } },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: user.id, isActive: true, roleId: role.id },
  });
  const client = await prisma.oAuthClient.create({
    data: {
      name: "n8n",
      vendor: "n8n",
      clientId: "client_ax_confine",
      redirectUris: ["https://example.com/cb"],
    },
  });
  accessToken = `ax_confine_${Date.now()}`;
  await prisma.assistantConnection.create({
    data: {
      userId: user.id,
      workspaceId,
      oauthClientId: client.id,
      // Subscribing and unsubscribing need write access (spec 078 T224).
      scopes: ["tasks.read", "tasks.write"],
      accessTokenHash: hashToken(accessToken),
      refreshTokenHash: hashToken(`rx_${accessToken}`),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
    },
  });
});

afterEach(() => {
  // The switch must never leak into a later test (or a later file).
  delete process.env["ASSISTANT_TOKEN_REST"];
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);
});

describe("an assistant token on an ordinary REST route", () => {
  it("A1: GET /workspaces/:id/projects gets 403 ASSISTANT_TOKEN_NOT_ALLOWED, the handler never runs", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}/projects`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(403);
    const body = res.json() as { success: boolean; error: { code: string; message: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("ASSISTANT_TOKEN_NOT_ALLOWED");
    expect(body.error.message).toBe(
      "This token works only on the assistant endpoint (/mcp) and the integration routes built for it.",
    );
    expect(res.body).not.toContain("leaked");
  });

  it("A2: the same request with ASSISTANT_TOKEN_REST=allow succeeds (switch restores old behaviour)", async () => {
    process.env["ASSISTANT_TOKEN_REST"] = "allow";
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}/projects`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { leaked: boolean; userId: string };
    expect(body.leaked).toBe(true);
    expect(body.userId).toBe(userId);
  });
});

describe("the allow-listed webhook-subscription routes keep working", () => {
  it("A3: POST /webhook-subscriptions creates a subscription (201, not 401/403)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        // The slug-binding path still runs on allow-listed routes; the
        // connection's own workspace passes the policy check.
        "x-tellzm-workspace-slug": WORKSPACE_SLUG,
      },
      payload: { url: "https://n8n.example.com/webhook/abc", eventType: "task.created" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { success: boolean; data: { endpointId: string; eventType: string } };
    expect(body.success).toBe(true);
    expect(body.data.endpointId).toBeDefined();
    expect(body.data.eventType).toBe("task.created");
    const row = await prisma.webhookEndpoint.findUnique({ where: { id: body.data.endpointId } });
    expect(row?.workspaceId).toBe(workspaceId);
  });

  it("A3b: DELETE /webhook-subscriptions/:endpointId removes it (204)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/webhook-subscriptions",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      payload: { url: "https://n8n.example.com/webhook/abc", eventType: "task.created" },
    });
    expect(created.statusCode).toBe(201);
    const endpointId = (created.json() as { data: { endpointId: string } }).data.endpointId;

    const del = await app.inject({
      method: "DELETE",
      url: `/webhook-subscriptions/${endpointId}`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(del.statusCode).toBe(204);
    const gone = await prisma.webhookEndpoint.findUnique({ where: { id: endpointId } });
    expect(gone).toBeNull();
  });
});

describe("refusals that must not change", () => {
  it("A4: an invalid ax_ token on an ordinary route gets 401", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}/projects`,
      headers: { authorization: "Bearer ax_never_issued" },
    });
    expect(res.statusCode).toBe(401);
    const body = res.json() as { error: { code: string } };
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("A5: a valid token on a path that matches no route gets 404 (not 403)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/definitely/not/a/route",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("controls — other credentials unaffected", () => {
  it("A6: a valid token on GET /mcp/whoami still answers 200 from the route's own auth", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/mcp/whoami",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      success: boolean;
      data: { connectionId: string; workspaces: { id: string }[] };
    };
    expect(body.success).toBe(true);
    expect(body.data.connectionId).toBeDefined();
    expect(body.data.workspaces.some((w) => w.id === workspaceId)).toBe(true);
  });

  it("A7: a normal Clerk session still reaches the ordinary route", async () => {
        // Pre-set the personal-workspace flag so the plugin's fire-and-forget
    // provisioning never races the next test's TRUNCATE.
    await redis.set(`pw:${CLERK_ID}`, "1", "EX", 3600);
    const res = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}/projects`,
      headers: { authorization: `Bearer ${CLERK_ID}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { leaked: boolean; userId: string };
    expect(body.leaked).toBe(true);
    expect(body.userId).toBe(userId);
  });
});
