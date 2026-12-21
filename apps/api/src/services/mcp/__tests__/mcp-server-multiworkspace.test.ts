import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";

/**
 * Feature 077 — FR-021 / SC-010: enforcement is per *resolved* workspace.
 * The route resolves the target workspace (slug → header → default) BEFORE
 * buildMcpServer, so `connection.workspaceId` is already the resolved one.
 * This proves the gate (via invokeTool → checkAccess → assertMcpAccess) honors
 * that resolved workspace across all three dispatch lanes — a single CallTool,
 * `batch`, and `query` — so the same credential succeeds in a workspace with
 * MCP enabled and is refused in one where an admin disabled it. Kept in its own
 * file (its prisma mock is keyed by workspace id) after the batch-gate test was
 * reconciled with the peer's hardening.
 */

const { hasCapabilityMock, recordInvocationMock } = vi.hoisted(() => ({
  hasCapabilityMock: vi.fn(async (): Promise<boolean> => true),
  recordInvocationMock: vi.fn(async (): Promise<void> => {}),
}));

vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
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

vi.mock("../../permission-resolver.service.js", () => ({
  hasCapability: hasCapabilityMock,
}));

vi.mock("../audit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../audit.js")>();
  return { ...actual, recordInvocation: recordInvocationMock };
});

vi.mock("../../entity-snapshot/mcp-versioned-tools.js", () => ({
  maybeSnapshotAfterMcpTool: vi.fn(async () => {}),
}));

function testConnection(overrides: Partial<ResolvedConnection> = {}): ResolvedConnection {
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
    ...overrides,
  };
}

/** workspace.findUnique returns mcpEnabled keyed by the queried workspace id. */
function makePrisma(opts: { mcpEnabledById: Record<string, boolean> }) {
  const userFindUnique = vi.fn(async () => ({ id: "user_1", email: "a@b.c", name: "A" }));
  const workspaceFindUnique = vi.fn(async (args: { where: { id: string } }) => ({
    id: args.where.id,
    name: "W",
    slug: args.where.id,
    mcpEnabled: opts.mcpEnabledById[args.where.id] ?? true,
  }));
  return {
    prisma: {
      user: { findUnique: userFindUnique },
      workspace: { findUnique: workspaceFindUnique },
    } as never,
    userFindUnique,
    workspaceFindUnique,
  };
}

async function connectClient(prisma: unknown, conn: ResolvedConnection): Promise<Client> {
  const server = await buildMcpServer(conn, { prisma: prisma as never });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

type BatchResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  _meta?: { error?: { code?: string; message?: string } };
};

beforeEach(() => {
  recordInvocationMock.mockClear();
  hasCapabilityMock.mockClear();
  hasCapabilityMock.mockResolvedValue(true);
});

describe("T009 multi-workspace gate is per resolved workspaceId", () => {
  it("allows on ws_a (enabled) and refuses on ws_b (disabled) for CallTool, batch, and query", async () => {
    const { prisma, userFindUnique } = makePrisma({
      mcpEnabledById: { ws_a: true, ws_b: false },
    });

    const clientA = await connectClient(prisma, testConnection({ workspaceId: "ws_a" }));
    const singleOk = (await clientA.callTool({ name: "whoami", arguments: {} })) as BatchResult;
    expect(singleOk.isError).toBeFalsy();

    const batchOk = (await clientA.callTool({
      name: "batch",
      arguments: { operations: [{ tool: "whoami", args: {} }] },
    })) as BatchResult;
    expect(batchOk.isError).toBeFalsy();
    expect((JSON.parse(batchOk.content[0]!.text) as { results: Array<{ status: string }> }).results[0]!.status).toBe("ok");

    const queryOk = (await clientA.callTool({
      name: "query",
      arguments: { operations: [{ tool: "whoami", args: {} }] },
    })) as BatchResult;
    expect(queryOk.isError).toBeFalsy();
    expect((JSON.parse(queryOk.content[0]!.text) as { results: Array<{ status: string }> }).results[0]!.status).toBe("ok");

    userFindUnique.mockClear();
    const clientB = await connectClient(prisma, testConnection({ workspaceId: "ws_b" }));

    const singleBad = (await clientB.callTool({ name: "whoami", arguments: {} })) as BatchResult;
    expect(singleBad.isError).toBe(true);
    expect(singleBad._meta?.error?.code).toBe("MCP_DISABLED_WORKSPACE");
    expect(userFindUnique).not.toHaveBeenCalled();

    const batchBad = (await clientB.callTool({
      name: "batch",
      arguments: { operations: [{ tool: "whoami", args: {} }] },
    })) as BatchResult;
    expect(batchBad.isError).toBe(true);
    expect(batchBad._meta?.error?.code).toBe("MCP_DISABLED_WORKSPACE");

    const queryBad = (await clientB.callTool({
      name: "query",
      arguments: { operations: [{ tool: "whoami", args: {} }] },
    })) as BatchResult;
    expect(queryBad.isError).toBe(true);
    expect(queryBad._meta?.error?.code).toBe("MCP_DISABLED_WORKSPACE");
  });
});
