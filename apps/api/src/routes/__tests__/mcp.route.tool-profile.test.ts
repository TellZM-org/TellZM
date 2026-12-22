/**
 * T017 — `?profile=` selects the MCP listing profile (feature 077).
 * Narrowing/selection only; falls back to stored / "full" when absent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import Fastify from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import { hashToken } from "../../services/oauth.service.js";
import {
  resolveEffectiveToolProfile,
} from "../mcp.route.js";

const buildMcpServerMock = vi.hoisted(() =>
  vi.fn(async () => ({
    connect: vi.fn(async () => {}),
  })),
);

vi.mock("../../services/mcp/mcp-server.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/mcp/mcp-server.js")>();
  return {
    ...actual,
    buildMcpServer: buildMcpServerMock,
  };
});

vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return {
    ...actual,
    getMcpLimits: vi.fn(async () => ({
      allowMcpConnections: true,
      maxMcpConnections: 5,
      mcpRateLimitPerMinute: 60,
      mcpAllowWriteScopes: true,
    })),
  };
});

vi.mock("../../services/mcp/rate-limit.js", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

// Transport hijacks the reply — stub so inject can finish without a real MCP session.
vi.mock("@modelcontextprotocol/sdk/server/streamableHttp.js", () => ({
  StreamableHTTPServerTransport: class {
    async handleRequest(
      _req: unknown,
      res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (b: string) => void },
    ) {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    }
  },
}));

import mcpRoute from "../mcp.route.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

describe("resolveEffectiveToolProfile", () => {
  it("honors a valid ?profile= query value", () => {
    expect(resolveEffectiveToolProfile("agent", "full")).toBe("agent");
    expect(resolveEffectiveToolProfile("full", "agent")).toBe("full");
  });

  it("ignores invalid query values and falls back to stored, then full", () => {
    expect(resolveEffectiveToolProfile("nope", "agent")).toBe("agent");
    expect(resolveEffectiveToolProfile(undefined, "agent")).toBe("agent");
    expect(resolveEffectiveToolProfile(undefined, "full")).toBe("full");
    expect(resolveEffectiveToolProfile(undefined, null)).toBe("full");
    expect(resolveEffectiveToolProfile("bogus", null)).toBe("full");
    expect(resolveEffectiveToolProfile(undefined, "weird")).toBe("full");
  });
});

describe("MCP route ?profile= plumbing", () => {
  let token: string;
  let workspaceId: string;

  async function buildApp() {
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("redis", redis);
    app.decorate("socketService", null as never);
    await app.register(mcpRoute);
    await app.ready();
    return app;
  }

  beforeEach(async () => {
    buildMcpServerMock.mockClear();
    await prisma.assistantConnection.deleteMany({});
    await prisma.oAuthClient.deleteMany({});
    await prisma.workspaceMember.deleteMany({});
    await prisma.workspace.deleteMany({});
    await prisma.company.deleteMany({});
    await prisma.user.deleteMany({});
    await prisma.systemSettings.deleteMany({ where: { key: "plan_limits" } });

    const user = await prisma.user.create({
      data: { clerkId: "user_mcp_prof", email: "mcpprof@example.com", name: "Prof" },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: "Prof WS",
        slug: "prof-mcp",
        mcpEnabled: true,
        company: { create: { name: "CoProf", slug: "co-mcp-prof" } },
      },
    });
    workspaceId = ws.id;
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: user.id, isActive: true },
    });
    const client = await prisma.oAuthClient.create({
      data: {
        name: "Claude",
        vendor: "anthropic",
        clientId: "client_mcp_prof",
        redirectUris: ["https://example.com/cb"],
      },
    });
    token = "ax_mcp_prof_token";
    await prisma.assistantConnection.create({
      data: {
        userId: user.id,
        workspaceId,
        oauthClientId: client.id,
        scopes: ["tasks.read"],
        accessTokenHash: hashToken(token),
        refreshTokenHash: hashToken("rx_mcp_prof_token"),
        accessTokenExpiresAt: new Date(Date.now() + 3600_000),
        toolProfile: "agent",
      },
    });
  });

  it("passes ?profile=full into buildMcpServer (selection; does not widen scopes)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mcp?profile=full",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        host: "api.tellzm.com",
      },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    // Plan/auth gates cleared; the discriminating assertion is the profile
    // passed into buildMcpServer (listing-only — scopes unchanged).
    expect(res.statusCode).not.toBe(401);
    expect(res.statusCode).not.toBe(403);
    expect(buildMcpServerMock).toHaveBeenCalled();
    const call0 = buildMcpServerMock.mock.calls[0] as unknown as [
      { scopes: string[] },
      { toolProfile?: string },
    ];
    expect(call0[1].toolProfile).toBe("full");
    expect(call0[0].scopes).toEqual(["tasks.read"]);
  });

  it("falls back to stored toolProfile when ?profile= is absent", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        host: "api.tellzm.com",
      },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(res.statusCode).not.toBe(403);
    expect(buildMcpServerMock).toHaveBeenCalled();
    const call0 = buildMcpServerMock.mock.calls[0] as unknown as [
      unknown,
      { toolProfile?: string },
    ];
    expect(call0[1].toolProfile).toBe("agent");
  });

  it("ignores an invalid ?profile= and uses stored", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mcp?profile=nope",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        host: "api.tellzm.com",
      },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(res.statusCode).not.toBe(403);
    expect(buildMcpServerMock).toHaveBeenCalled();
    const call0 = buildMcpServerMock.mock.calls[0] as unknown as [
      unknown,
      { toolProfile?: string },
    ];
    expect(call0[1].toolProfile).toBe("agent");
  });
});
