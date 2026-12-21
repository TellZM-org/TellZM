/**
 * Spec 081 T080 — hidden MCP tools on community installations.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { prisma } from "../../../__tests__/setup.js";
import { buildMcpServer } from "../mcp-server.js";
import { resetEditionForTests, setEditionPorts } from "../../../edition/registry.js";
import type { ResolvedConnection } from "../../oauth.service.js";

vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return {
    ...actual,
    getMcpLimits: vi.fn(async () => ({
      allowMcpConnections: true,
      maxMcpConnections: 5,
      mcpRateLimitPerMinute: 6000,
      mcpAllowWriteScopes: true,
    })),
  };
});
vi.mock("../../permission-resolver.service.js", () => ({
  hasCapability: vi.fn(async (): Promise<boolean> => true),
}));
vi.mock("../audit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../audit.js")>();
  return { ...actual, recordInvocation: vi.fn(async () => {}) };
});
vi.mock("../../entity-snapshot/mcp-versioned-tools.js", () => ({
  maybeSnapshotAfterMcpTool: vi.fn(async () => {}),
}));

function connection(): ResolvedConnection {
  return {
    id: "conn_hf",
    userId: "user_hf",
    workspaceId: "ws_hf",
    oauthClientId: "client_hf",
    scopes: ["pages.read", "pages.write", "tasks.read", "tasks.write"],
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
    oauthClient: { vendor: "test", name: "Test" },
  };
}

async function listToolNames(cloud: boolean): Promise<string[]> {
  resetEditionForTests();
  if (cloud) {
    setEditionPorts(
      {
        companies: {
          companyLimit: () => null,
          createsCompanyForNewUser: () => true,
        },
      },
      "ee",
    );
  }
  const server = await buildMcpServer(connection(), { prisma });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  const listed = await client.listTools();
  await client.close();
  return listed.tools.map((t) => t.name);
}

describe("hidden MCP tools (community)", () => {
  beforeEach(() => {
    resetEditionForTests();
  });

  it("publish_page is absent from tools/list on community", async () => {
    const names = await listToolNames(false);
    expect(names).not.toContain("publish_page");
  });

  it("publish_page is present on cloud", async () => {
    const names = await listToolNames(true);
    expect(names).toContain("publish_page");
  });

  it("direct call to publish_page is refused on community", async () => {
    const server = await buildMcpServer(connection(), { prisma });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientTransport);
    const result = (await client.callTool({
      name: "publish_page",
      arguments: { pageId: "p1" },
    })) as { isError?: boolean; content: Array<{ text?: string }> };
    await client.close();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/NOT_FOUND|Unknown tool/i);
  });
});
