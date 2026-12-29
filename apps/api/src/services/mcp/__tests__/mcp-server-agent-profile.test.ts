import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AGENT_PROFILE_TOOL_NAMES, buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import { isReadTool } from "../scope-guard.js";

/**
 * Agent tool-profile tests (feature 077 US2/US3).
 * Harness mirrors mcp-server-batch-authz.test.ts.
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

vi.mock("../../permission-resolver.service.js", async () => ({
  hasCapability: hasCapabilityMock,
  getEffectiveCapabilities: async () => ({
    capabilities: (await import("@axon/shared-types")).BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities,
  }),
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
    scopes: ["tasks.read", "tasks.write", "pages.read"],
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

function makePrisma() {
  const userFindUnique = vi.fn(async () => ({ id: "user_1", email: "a@b.c", name: "A" }));
  const workspaceFindUnique = vi.fn(async () => ({
    id: "ws_1",
    name: "W",
    slug: "w",
    mcpEnabled: true,
  }));
  return {
    prisma: {
      user: { findUnique: userFindUnique },
      workspace: { findUnique: workspaceFindUnique },
      workspaceMember: {
        findUnique: async () => ({ role: "OWNER", isActive: true, user: { deletedAt: null }, workspace: { deletedAt: null } }),
        findFirst: async () => ({ role: "OWNER", workspaceRole: null }),
      },
    } as never,
    userFindUnique,
    workspaceFindUnique,
  };
}

async function connectClient(
  prisma: unknown,
  conn: ResolvedConnection,
  toolProfile?: "agent" | "full",
): Promise<Client> {
  const server = await buildMcpServer(conn, {
    prisma: prisma as never,
    toolProfile,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

type CallResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  _meta?: { error?: { code?: string; message?: string } };
};

beforeEach(() => {
  recordInvocationMock.mockClear();
  hasCapabilityMock.mockClear();
  hasCapabilityMock.mockResolvedValue(true);
});

describe("isReadTool (R2)", () => {
  it("accepts .read scopes and the three context/discovery tools; refuses writes and other null-scope tools", () => {
    expect(isReadTool({ name: "list_tasks", requiredScope: "tasks.read" })).toBe(true);
    expect(isReadTool({ name: "create_task", requiredScope: "tasks.write" })).toBe(false);
    expect(isReadTool({ name: "whoami", requiredScope: null })).toBe(true);
    expect(isReadTool({ name: "get_connected_workspace", requiredScope: null })).toBe(true);
    expect(isReadTool({ name: "describe_tools", requiredScope: null })).toBe(true);
    expect(isReadTool({ name: "batch", requiredScope: null })).toBe(false);
    expect(isReadTool({ name: "create_workspace_role", requiredScope: null })).toBe(false);
  });
});

describe("T015 tools/list profile filter", () => {
  it("returns exactly the four agent tools when profile is agent", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection({ toolProfile: "agent" }), "agent");
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([...AGENT_PROFILE_TOOL_NAMES].sort());
  });

  it("returns the full catalogue when profile is full or omitted/null", async () => {
    const { prisma } = makePrisma();
    const fullClient = await connectClient(prisma, testConnection({ toolProfile: "full" }), "full");
    const fullNames = (await fullClient.listTools()).tools.map((t) => t.name);
    expect(fullNames.length).toBeGreaterThan(4);
    expect(fullNames).toContain("list_tasks");
    expect(fullNames).toContain("whoami");
    expect(fullNames).toContain("batch");
    expect(fullNames).toContain("query");
    expect(fullNames).toContain("describe_tools");

    const nullClient = await connectClient(prisma, testConnection({ toolProfile: null }));
    const nullNames = (await nullClient.listTools()).tools.map((t) => t.name);
    expect(nullNames.length).toBe(fullNames.length);
  });
});

describe("T016 query read-only dispatch", () => {
  it("allows a read-scoped op and null-scope context tools; refuses a write-scoped op", async () => {
    const { prisma, userFindUnique } = makePrisma();
    const client = await connectClient(prisma, testConnection(), "agent");

    const ok = (await client.callTool({
      name: "query",
      arguments: {
        operations: [
          { tool: "whoami", args: {} },
          { tool: "get_connected_workspace", args: {} },
        ],
      },
    })) as CallResult;
    expect(ok.isError).toBeFalsy();
    const okBody = JSON.parse(ok.content[0]!.text) as {
      results: Array<{ tool: string; status: string }>;
      succeeded: number;
    };
    expect(okBody.results.map((r) => r.status)).toEqual(["ok", "ok"]);
    expect(okBody.succeeded).toBe(2);

    userFindUnique.mockClear();
    const write = (await client.callTool({
      name: "query",
      arguments: {
        operations: [{ tool: "create_task", args: { title: "x", projectId: "p" } }],
      },
    })) as CallResult;
    expect(write.isError).toBeFalsy();
    const writeBody = JSON.parse(write.content[0]!.text) as {
      results: Array<{ tool: string; status: string; code?: string; error?: string }>;
    };
    expect(writeBody.results[0]!.status).toBe("error");
    expect(writeBody.results[0]!.code).toBe("FORBIDDEN");
    expect(writeBody.results[0]!.error).toMatch(/not permitted through query/i);
    // Fail-closed: write handler must never run (create_task would hit prisma).
    expect(userFindUnique).not.toHaveBeenCalled();
  });
});

describe("T025 describe_tools scope filter + usable schema", () => {
  it("never returns a scope-forbidden tool; returned inputSchema builds a batch op", async () => {
    const { prisma } = makePrisma();
    // Only tasks.read — pages tools must not appear.
    const client = await connectClient(
      prisma,
      testConnection({ scopes: ["tasks.read"] }),
      "agent",
    );

    const res = (await client.callTool({
      name: "describe_tools",
      arguments: { module: "tasks" },
    })) as CallResult;
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0]!.text) as {
      tools: Array<{
        name: string;
        requiredScope: string | null;
        inputSchema: Record<string, unknown>;
      }>;
    };
    expect(body.tools.length).toBeGreaterThan(0);
    for (const t of body.tools) {
      if (t.requiredScope !== null) {
        expect(t.requiredScope).toBe("tasks.read");
      }
    }
    expect(body.tools.some((t) => t.requiredScope === "pages.write")).toBe(false);
    expect(body.tools.some((t) => t.requiredScope === "tasks.write")).toBe(false);

    const sample = body.tools.find((t) => t.name === "list_tasks") ?? body.tools[0]!;
    expect(sample.inputSchema).toBeTruthy();
    expect(sample.inputSchema["type"]).toBe("object");

    // Build a batch op from the schema and run it (list_tasks needs no required args).
    const batchRes = (await client.callTool({
      name: "batch",
      arguments: {
        operations: [{ tool: sample.name, args: {} }],
        dry_run: true,
      },
    })) as CallResult;
    const batchBody = JSON.parse(batchRes.content[0]!.text) as {
      operations: Array<{ tool: string; valid: boolean }>;
    };
    expect(batchBody.operations[0]!.tool).toBe(sample.name);
    expect(batchBody.operations[0]!.valid).toBe(true);
  });
});

describe("T026 reachability on agent profile", () => {
  it("dispatches a non-listed tool by name via batch and query", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection(), "agent");

    const listed = (await client.listTools()).tools.map((t) => t.name);
    expect(listed).not.toContain("list_tasks");
    expect(listed).not.toContain("get_connected_workspace");

    // query path — read tool not in the listed four
    const q = (await client.callTool({
      name: "query",
      arguments: { operations: [{ tool: "get_connected_workspace", args: {} }] },
    })) as CallResult;
    expect(q.isError).toBeFalsy();
    const qBody = JSON.parse(q.content[0]!.text) as {
      results: Array<{ status: string }>;
    };
    expect(qBody.results[0]!.status).toBe("ok");

    // batch path — same (any entitled tool)
    const b = (await client.callTool({
      name: "batch",
      arguments: { operations: [{ tool: "whoami", args: {} }] },
    })) as CallResult;
    expect(b.isError).toBeFalsy();
    const bBody = JSON.parse(b.content[0]!.text) as {
      results: Array<{ status: string }>;
    };
    expect(bBody.results[0]!.status).toBe("ok");
  });
});
