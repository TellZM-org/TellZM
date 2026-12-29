import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";

/**
 * Security regression tests for the `batch` tool.
 *
 * `batch` used to run its inner operations through only a scope check — it
 * skipped `assertMcpAccess` (the workspace MCP master-switch, the per-role
 * `use_mcp_tools` capability, and the per-connection `revokedTools`) and never
 * wrote an audit row per inner op. So a tool an admin had revoked or disabled
 * still executed through `batch`, invisibly. The fix routes every inner op
 * through the same `invokeTool` pipeline as a direct `CallTool`.
 *
 * The discriminating assertions are: (a) a refused inner tool's handler never
 * runs, (b) each inner op produces an audit row with its own outcome, and (c)
 * a refusal keeps its spec code — in best-effort and in atomic mode. A test
 * that only checked "batch runs two reads" would pass against the broken code
 * too.
 */

type AuditEntry = { toolName: string; resultStatus: string; errorCode?: string };

// Mock fns created via vi.hoisted so they exist when the hoisted vi.mock
// factories below reference them.
const { hasCapabilityMock, recordInvocationMock, getMcpLimitsMock } = vi.hoisted(() => ({
  hasCapabilityMock: vi.fn(async (): Promise<boolean> => true),
  recordInvocationMock: vi.fn(async (_prisma: unknown, _entry: AuditEntry): Promise<void> => {}),
  getMcpLimitsMock: vi.fn(async () => ({
    allowMcpConnections: true,
    maxMcpConnections: 5,
    mcpRateLimitPerMinute: 60,
    mcpAllowWriteScopes: true,
  })),
}));

// Plan limits: writes allowed by default, so effectiveScopes == granted scopes.
vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return { ...actual, getMcpLimits: getMcpLimitsMock };
});

// Role capability gate — controllable per test.
vi.mock("../../permission-resolver.service.js", () => ({
  hasCapability: hasCapabilityMock,
}));

// Audit sink — assert one row per inner op.
vi.mock("../audit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../audit.js")>();
  return { ...actual, recordInvocation: recordInvocationMock };
});

// Versioned-entity snapshot — no-op (no DB in these unit tests).
vi.mock("../../entity-snapshot/mcp-versioned-tools.js", () => ({
  maybeSnapshotAfterMcpTool: vi.fn(async () => {}),
}));

// The GTD module (unused here) is replaced by two probes: one refuses with a plan error, so the plan-code paths run
// without a database, and one has no entry in tool-rights.ts, as a new tool that somebody forgot.
const { forgottenHandler } = vi.hoisted(() => ({ forgottenHandler: vi.fn(async () => ({ ran: true })) }));
vi.mock("../tools/gtd.tools.js", async () => {
  const { McpPlanError } = await import("../../../lib/mcp-errors.js");
  return {
    getGtdTools: () => [
      {
        name: "forgotten_probe",
        description: "Test tool: nobody said which right it needs.",
        requiredScope: "tasks.read",
        inputSchema: { type: "object", properties: {} },
        handler: forgottenHandler,
      },
      {
        name: "list_gtd_items",
        description: "Test tool: always over its plan limit.",
        requiredScope: null,
        inputSchema: { type: "object", properties: {} },
        handler: async () => {
          throw new McpPlanError("PLAN_LIMIT_EXCEEDED", "Plan limit reached", { limit: 3 });
        },
      },
    ],
  };
});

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

function makePrisma(opts: { mcpEnabled?: boolean } = {}) {
  const userFindUnique = vi.fn(async () => ({ id: "user_1", email: "a@b.c", name: "A" }));
  const workspaceFindUnique = vi.fn(async () => ({
    id: "ws_1",
    name: "W",
    slug: "w",
    mcpEnabled: opts.mcpEnabled ?? true,
  }));
  return {
    prisma: { user: { findUnique: userFindUnique }, workspace: { findUnique: workspaceFindUnique } } as never,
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

type CallResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  _meta?: { error?: { code?: string; message?: string; details?: Record<string, unknown> } };
};

type BatchBody = {
  results: Array<{ tool: string; status: string; error?: string; code?: string; details?: Record<string, unknown> }>;
  succeeded: number;
};

type DryRunBody = {
  dry_run: boolean;
  operations: Array<{ tool: string; valid: boolean; error?: string; code?: string }>;
};

function audits(): AuditEntry[] {
  return recordInvocationMock.mock.calls.map((c) => c[1]);
}

function auditOf(toolName: string): AuditEntry | undefined {
  return audits().find((a) => a.toolName === toolName);
}

async function callBatch(
  client: Client,
  operations: Array<{ tool: string; args: Record<string, unknown> }>,
  extra: Record<string, unknown> = {},
): Promise<CallResult> {
  return (await client.callTool({ name: "batch", arguments: { operations, ...extra } })) as CallResult;
}

beforeEach(() => {
  recordInvocationMock.mockClear();
  hasCapabilityMock.mockClear();
  hasCapabilityMock.mockResolvedValue(true);
  getMcpLimitsMock.mockClear();
});

describe("batch — gate + audit on every inner op", () => {
  it("runs allowed read ops and writes one audit row per inner op", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection());

    const res = await callBatch(client, [
      { tool: "whoami", args: {} },
      { tool: "get_connected_workspace", args: {} },
    ]);

    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0]!.text) as BatchBody;
    expect(body.results.map((r) => r.status)).toEqual(["ok", "ok"]);
    expect(body.succeeded).toBe(2);

    // Each inner op is audited (previously batch wrote nothing for inner ops).
    const audited = audits().map((a) => a.toolName);
    expect(audited).toContain("whoami");
    expect(audited).toContain("get_connected_workspace");
  });

  it("refuses a revoked inner tool through batch — and never executes its handler", async () => {
    const { prisma, userFindUnique } = makePrisma();
    // batch is NOT revoked; only the inner tool is. Proves the INNER-op gate,
    // not merely the outer gate on `batch`.
    const client = await connectClient(prisma, testConnection({ revokedTools: ["whoami"] }));

    const res = await callBatch(client, [{ tool: "whoami", args: {} }]);

    expect(res.isError).toBeFalsy(); // the batch call itself succeeds
    const body = JSON.parse(res.content[0]!.text) as BatchBody;
    expect(body.results[0]!.status).toBe("error");
    expect(body.results[0]!.error).toMatch(/revoked/i);
    expect(body.results[0]!.code).toBe("FORBIDDEN");

    // whoami's handler is the only caller of user.findUnique — it must not have run.
    expect(userFindUnique).not.toHaveBeenCalled();

    // The refused inner op is audited as a forbidden attempt, not dropped.
    expect(auditOf("whoami")).toMatchObject({ resultStatus: "forbidden", errorCode: "TOOL_REVOKED" });
  });

  it("refuses an inner op whose scope the connection lacks — and never executes it", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection({ scopes: ["tasks.read"] }));

    const res = await callBatch(client, [{ tool: "create_task", args: { projectId: "p_1", title: "T" } }]);

    const body = JSON.parse(res.content[0]!.text) as BatchBody;
    expect(body.results[0]).toMatchObject({ status: "error", code: "INSUFFICIENT_SCOPE" });
    expect(auditOf("create_task")).toMatchObject({ resultStatus: "insufficient_scope", errorCode: "tasks.write" });
  });

  it("refuses a write op when the plan narrows the connection to read scopes", async () => {
    getMcpLimitsMock.mockResolvedValueOnce({
      allowMcpConnections: true,
      maxMcpConnections: 5,
      mcpRateLimitPerMinute: 60,
      mcpAllowWriteScopes: false,
    });
    const { prisma } = makePrisma();
    // The connection was granted tasks.write; the plan takes it away.
    const client = await connectClient(prisma, testConnection());

    const res = await callBatch(client, [{ tool: "create_task", args: { projectId: "p_1", title: "T" } }]);

    const body = JSON.parse(res.content[0]!.text) as BatchBody;
    expect(body.results[0]).toMatchObject({ status: "error", code: "INSUFFICIENT_SCOPE" });
  });

  it("keeps a plan error's code per op in best-effort mode", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection());

    const res = await callBatch(client, [
      { tool: "list_gtd_items", args: {} },
      { tool: "whoami", args: {} },
    ]);

    const body = JSON.parse(res.content[0]!.text) as BatchBody;
    expect(body.results.map((r) => r.code ?? "ok")).toEqual(["PLAN_LIMIT_EXCEEDED", "ok"]);
    expect(body.results[0]!.details).toEqual({ limit: 3 });
    expect(auditOf("list_gtd_items")).toMatchObject({ resultStatus: "forbidden", errorCode: "PLAN_LIMIT_EXCEEDED" });
  });

  it("atomic mode aborts with the inner op's own code and details, not a guessed one", async () => {
    const { prisma, userFindUnique } = makePrisma();
    const client = await connectClient(prisma, testConnection());

    const res = await callBatch(
      client,
      [
        { tool: "list_gtd_items", args: {} },
        { tool: "whoami", args: {} },
      ],
      { mode: "atomic" },
    );

    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("PLAN_LIMIT_EXCEEDED");
    expect(res._meta?.error?.details).toEqual({ limit: 3 });
    // The batch stopped at the first refusal.
    expect(userFindUnique).not.toHaveBeenCalled();
    // The op's row says why; batch's own row says it aborted.
    expect(auditOf("list_gtd_items")).toMatchObject({ resultStatus: "forbidden", errorCode: "PLAN_LIMIT_EXCEEDED" });
    expect(auditOf("batch")).toMatchObject({ resultStatus: "error", errorCode: "BATCH_ABORTED" });
  });

  it("atomic mode keeps a revoked or out-of-scope op's code", async () => {
    const { prisma } = makePrisma();
    const revoked = await connectClient(prisma, testConnection({ revokedTools: ["whoami"] }));
    const r1 = await callBatch(revoked, [{ tool: "whoami", args: {} }], { mode: "atomic" });
    expect(r1._meta?.error?.code).toBe("FORBIDDEN");

    const readOnly = await connectClient(prisma, testConnection({ scopes: ["tasks.read"] }));
    const r2 = await callBatch(readOnly, [{ tool: "create_task", args: { projectId: "p_1", title: "T" } }], {
      mode: "atomic",
    });
    expect(r2._meta?.error?.code).toBe("INSUFFICIENT_SCOPE");
  });

  it("refuses a batch nested inside a batch — and never runs its operations", async () => {
    const { prisma, userFindUnique } = makePrisma();
    const client = await connectClient(prisma, testConnection());

    const res = await callBatch(client, [
      { tool: "batch", args: { operations: [{ tool: "whoami", args: {} }] } },
    ]);

    const body = JSON.parse(res.content[0]!.text) as BatchBody;
    expect(body.results[0]).toMatchObject({ status: "error", code: "VALIDATION" });
    expect(userFindUnique).not.toHaveBeenCalled();
    // Two `batch` rows: the inner refusal, then the outer call.
    const batchRows = audits().filter((a) => a.toolName === "batch");
    expect(batchRows[0]).toMatchObject({ resultStatus: "error", errorCode: "NESTED_BATCH" });
    expect(auditOf("whoami")).toBeUndefined();
  });

  it("refuses the whole batch when the workspace MCP master-switch is off", async () => {
    const { prisma, userFindUnique } = makePrisma({ mcpEnabled: false });
    const client = await connectClient(prisma, testConnection());

    const res = await callBatch(client, [{ tool: "whoami", args: {} }]);

    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("MCP_DISABLED_WORKSPACE");
    // Gate fails on `batch` itself before any inner op runs.
    expect(userFindUnique).not.toHaveBeenCalled();
  });

  it("refuses the whole batch when the role lacks use_mcp_tools", async () => {
    hasCapabilityMock.mockResolvedValue(false);
    const { prisma, userFindUnique } = makePrisma();
    const client = await connectClient(prisma, testConnection());

    const res = await callBatch(client, [{ tool: "whoami", args: {} }]);

    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("MCP_DISABLED_ROLE");
    expect(userFindUnique).not.toHaveBeenCalled();
  });
});

describe("a tool without an entry in tool-rights.ts", () => {
  it("is refused for everybody, on every way in, and never runs", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection());
    const message = "This tool is not available: it does not say which right it needs.";
    const operations = [{ tool: "forgotten_probe", args: {} }];

    const direct = (await client.callTool({ name: "forgotten_probe", arguments: {} })) as CallResult;
    expect(direct._meta?.error).toMatchObject({ code: "FORBIDDEN", message });
    expect(auditOf("forgotten_probe")).toMatchObject({ resultStatus: "forbidden", errorCode: "TOOL_RIGHT_MISSING" });
    for (const name of ["batch", "query"]) {
      const res = (await client.callTool({ name, arguments: { operations } })) as CallResult;
      const body = JSON.parse(res.content[0]!.text) as BatchBody;
      expect(body.results[0], name).toMatchObject({ status: "error", code: "FORBIDDEN", error: message });
    }
    const dry = JSON.parse((await callBatch(client, operations, { dry_run: true })).content[0]!.text) as DryRunBody;
    expect(dry.operations[0]).toMatchObject({ valid: false, code: "FORBIDDEN" });
    expect(forgottenHandler).not.toHaveBeenCalled();
  });
});

describe("batch dry_run — the same gate, nothing executed", () => {
  it("reports a revoked inner tool as invalid without executing it", async () => {
    const { prisma, userFindUnique } = makePrisma();
    const client = await connectClient(prisma, testConnection({ revokedTools: ["whoami"] }));

    const res = await callBatch(client, [{ tool: "whoami", args: {} }], { dry_run: true });

    const body = JSON.parse(res.content[0]!.text) as DryRunBody;
    expect(body.dry_run).toBe(true);
    expect(body.operations[0]).toMatchObject({ valid: false, code: "FORBIDDEN" });
    expect(body.operations[0]!.error).toMatch(/revoked/i);
    expect(userFindUnique).not.toHaveBeenCalled();
  });

  it("reports a missing scope and a nested batch with their codes", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection({ scopes: ["tasks.read"] }));

    const res = await callBatch(
      client,
      [
        { tool: "create_task", args: { projectId: "p_1", title: "T" } },
        { tool: "batch", args: { operations: [] } },
        { tool: "whoami", args: {} },
      ],
      { dry_run: true },
    );

    const body = JSON.parse(res.content[0]!.text) as DryRunBody;
    expect(body.operations.map((o) => o.code ?? "valid")).toEqual(["INSUFFICIENT_SCOPE", "VALIDATION", "valid"]);
    // Only the outer batch call is audited; a dry run executes nothing.
    expect(audits().map((a) => a.toolName)).toEqual(["batch"]);
  });
});

describe("direct CallTool — the same pipeline", () => {
  it("refuses a revoked tool as FORBIDDEN and audits it as forbidden", async () => {
    const { prisma, userFindUnique } = makePrisma();
    const client = await connectClient(prisma, testConnection({ revokedTools: ["whoami"] }));

    const res = (await client.callTool({ name: "whoami", arguments: {} })) as CallResult;

    expect(res.isError).toBe(true);
    expect(res._meta?.error?.code).toBe("FORBIDDEN");
    expect(userFindUnique).not.toHaveBeenCalled();
    expect(auditOf("whoami")).toMatchObject({ resultStatus: "forbidden", errorCode: "TOOL_REVOKED" });
  });

  it("refuses a tool outside the connection's scopes", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection({ scopes: ["tasks.read"] }));

    const res = (await client.callTool({
      name: "create_task",
      arguments: { projectId: "p_1", title: "T" },
    })) as CallResult;

    expect(res._meta?.error?.code).toBe("INSUFFICIENT_SCOPE");
    expect(auditOf("create_task")).toMatchObject({ resultStatus: "insufficient_scope" });
  });

  it("returns a plan error with its code and details", async () => {
    const { prisma } = makePrisma();
    const client = await connectClient(prisma, testConnection());

    const res = (await client.callTool({ name: "list_gtd_items", arguments: {} })) as CallResult;

    expect(res._meta?.error?.code).toBe("PLAN_LIMIT_EXCEEDED");
    expect(res._meta?.error?.details).toEqual({ limit: 3 });
  });
});
