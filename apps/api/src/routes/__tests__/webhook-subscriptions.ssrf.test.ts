/**
 * Spec 078 T218 + T213 — the /webhook-subscriptions route stores an outbound
 * endpoint URL and a signing secret.
 *
 * T218 (save time): a URL that is not http(s) or a literal private address is
 * refused 400 VALIDATION_ERROR while the user is typing it; a host NAME is
 * accepted (it is judged at connect time).
 *
 * T213: rows created here previously had no secretEnc, so the webhook worker
 * could not sign deliveries. Creation now writes secretEnc (AES-256-GCM via
 * lib/crypto encryptString, same as integration.service.createWebhookEndpoint)
 * while the plain secret column keeps its old role.
 *
 * Harness: bare Fastify, real prisma, real route. The route resolves its own
 * Bearer MCP access token (AssistantConnection), so no auth plugin is needed.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const ENCRYPTION_KEY = "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8";
process.env["ENCRYPTION_KEY"] ??= ENCRYPTION_KEY;

import { prisma } from "../../__tests__/setup.js";
import { encryptString, decryptString } from "../../lib/crypto.js";
import webhookSubscriptionsRoute from "../../routes/webhook-subscriptions.route.js";
import { hashToken } from "../../services/oauth.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);
const BLOCKED_MESSAGE = "The URL points to an address that is not allowed";

let app: FastifyInstance;
let accessToken: string;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(webhookSubscriptionsRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_ssrf_sub_${s}`, email: `ssrf-sub-${s}@local`, name: "SSRF Subscribe" },
  });
  const ws = await prisma.workspace.create({
    data: {
      name: `WS ssrf sub ${s}`,
      slug: `ws-ssrf-sub-${s}`,
      company: { create: { name: `Co ${s}`, slug: `co-${s}` } },
      // T224: the routes apply the assistant server's access gate, whose role
      // layer needs use_mcp_tools on the member's role.
    },
  });
  const ownerRole = await prisma.workspaceRole.create({
    data: { workspaceId: ws.id, name: `Owner ${s}`, capabilities: { use_mcp_tools: true } },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: ws.id, userId: user.id, role: "OWNER", isActive: true, roleId: ownerRole.id },
  });
  const client = await prisma.oAuthClient.create({
    data: {
      name: "n8n",
      vendor: "n8n",
      clientId: `client_${s}`,
      redirectUris: ["https://example.com/cb"],
    },
  });
  accessToken = `ax_ssrf_${s}_${Date.now()}`;
  await prisma.assistantConnection.create({
    data: {
      userId: user.id,
      workspaceId: ws.id,
      oauthClientId: client.id,
      // T224: creating or deleting a subscription needs a write scope.
      scopes: ["tasks.read", "tasks.write"],
      accessTokenHash: hashToken(accessToken),
      refreshTokenHash: hashToken(`rx_${accessToken}`),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
    },
  });
});

const post = (url: string) =>
  app.inject({
    method: "POST",
    url: "/webhook-subscriptions",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { url, eventType: "task.created" },
  });

describe("save-time URL validation on POST /webhook-subscriptions (T218)", () => {
  it("refuses the cloud metadata address (400 VALIDATION_ERROR, no endpoint row)", async () => {
    const res = await post("http://169.254.169.254/latest/meta-data/");
    expect(res.statusCode).toBe(400);
    const body = res.json() as { success: boolean; error: { code: string; message: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.message).toBe(BLOCKED_MESSAGE);
    expect(await prisma.webhookEndpoint.count()).toBe(0);
  });

  it("refuses another literal private address (400)", async () => {
    const res = await post("http://10.0.0.5:6379/");
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { message: string } }).error.message).toBe(BLOCKED_MESSAGE);
  });

  it("refuses a non-http(s) scheme (400)", async () => {
    const res = await post("ftp://example.com/hook");
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  });

  it("accepts a host NAME that will be judged at connect time (control)", async () => {
    const res = await post("http://localhost:5678/webhook");
    expect(res.statusCode).toBe(201);
    expect(await prisma.webhookEndpoint.count()).toBe(1);
  });

  it("accepts a public https URL (control)", async () => {
    const res = await post("https://hooks.example.net/sink");
    expect(res.statusCode).toBe(201);
  });
});

describe("secretEnc is written on creation (T213)", () => {
  it("the created row carries secretEnc that decrypts to the returned secret; plain secret kept as-is", async () => {
    const res = await post("https://hooks.example.net/sink");
    expect(res.statusCode).toBe(201);
    const dto = (res.json() as { data: { endpointId: string; secret: string } }).data;
    const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: dto.endpointId } });
    expect(row.secret).toBe(dto.secret); // plain column unchanged
    expect(row.secretEnc).toBeTruthy();
    expect(decryptString(row.secretEnc!, ENCRYPTION_KEY)).toBe(dto.secret);
    expect(encryptString(dto.secret, ENCRYPTION_KEY)).not.toBeNull();
  });
});
