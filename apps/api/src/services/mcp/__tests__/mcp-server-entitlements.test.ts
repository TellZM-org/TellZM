import { describe, it, expect, vi, beforeEach } from "vitest";
import { getMcpLimits } from "../../../edition/entitlements.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";

vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return {
    ...actual,
    getMcpLimits: vi.fn(actual.getMcpLimits),
  };
});

function testConnection(): ResolvedConnection {
  return {
    id: "conn_1",
    userId: "user_1",
    workspaceId: "ws_1",
    oauthClientId: "client_1",
    scopes: ["tasks.read", "tasks.write"],
    workspacePolicyMode: null,
    workspacePolicyIds: [],
    createdAt: new Date(),
    accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
    accessTokenHash: "h",
    refreshTokenHash: "r",
    refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
    lastUsedAt: null,
    label: null,
    resourceFilter: null,
    revokedTools: [],
    toolProfile: null,
    oauthClient: { vendor: "anthropic", name: "Claude" },
  };
}

describe("buildMcpServer plan limits via getMcpLimits", () => {
  beforeEach(() => {
    vi.mocked(getMcpLimits).mockReset();
  });

  it("calls getMcpLimits for the connection workspace", async () => {
    vi.mocked(getMcpLimits).mockResolvedValue({
      allowMcpConnections: true,
      maxMcpConnections: 2,
      mcpRateLimitPerMinute: 60,
      mcpAllowWriteScopes: false,
    });

    const prisma = {
      user: { findUnique: vi.fn(async () => ({ id: "user_1", email: "a@b.c", name: "A" })) },
      workspace: {
        findUnique: vi.fn(async () => ({ id: "ws_1", name: "W", slug: "w" })),
      },
    };

    await buildMcpServer(testConnection(), { prisma: prisma as never });
    expect(getMcpLimits).toHaveBeenCalledWith(prisma, "ws_1");
  });

  it("system admins still invoke getMcpLimits (bypass happens downstream)", async () => {
    vi.mocked(getMcpLimits).mockResolvedValue({
      allowMcpConnections: true,
      maxMcpConnections: 2,
      mcpRateLimitPerMinute: 60,
      mcpAllowWriteScopes: false,
    });

    const prisma = {
      user: { findUnique: vi.fn(async () => ({ id: "user_1", email: "a@b.c", name: "A" })) },
      workspace: {
        findUnique: vi.fn(async () => ({ id: "ws_1", name: "W", slug: "w" })),
      },
    };

    await buildMcpServer(testConnection(), { prisma: prisma as never, isSystemAdmin: true });
    expect(getMcpLimits).toHaveBeenCalledWith(prisma, "ws_1");
  });
});
