/**
 * Builds a per-request MCP `Server` instance bound to a resolved
 * AssistantConnection. Every registered tool runs through the same pipeline:
 *
 *    incoming tool call
 *      → scope-guard check
 *      → service delegation
 *      → audit record
 *      → JSON response envelope
 *
 * Tool modules live under `./tools/` and each exports a `getXxxTools()`
 * function returning a `ToolDefinition[]`. Adding a new tool is just: create
 * a module, return its definitions, append to the `allTools` array below.
 */
import { rightAlarm } from "../../lib/right-asked.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { PrismaClient } from "@prisma/client";
import {
  mcpError,
  InsufficientScopeError,
  McpPlanError,
  McpServiceError,
  type McpErrorCode,
} from "../../lib/mcp-errors.js";
import { recordInvocation } from "./audit.js";
import { toolRefusal, toolsClosedTo } from "./tool-rights.js";
import { getPort } from "../../edition/registry.js";
import { withAbsoluteFileUrls, withFilePaths } from "../../lib/stored-file-address.js";
import { withWriteSource } from "../page/live/write-source.js";
import {
  requireScope,
  requireAnyScope,
  assertMcpAccess,
  isReadTool,
  WorkspaceMcpDisabledError,
  RoleMcpDisabledError,
  ToolRevokedError,
} from "./scope-guard.js";
import { maybeSnapshotAfterMcpTool } from "../entity-snapshot/mcp-versioned-tools.js";
import type { ResolvedConnection } from "../oauth.service.js";
import type { ToolContext, ToolDefinition } from "./tools/types.js";
import { takeImages } from "./tools/types.js";
import type { SocketService } from "../../lib/socket-service.js";
import {
  MODULE_CATALOG,
  moduleIdForTool,
  normalizeModuleId,
} from "./catalog.service.js";
import {
  collectDomainToolDefinitions,
  DISPATCH_INPUT_SCHEMA,
} from "./tool-registry.js";
import { getMcpLimits } from "../../edition/entitlements.js";
import { isHiddenMcpTool } from "../../edition/hidden-features.js";
import { isOwnInstallation } from "../installation.service.js";

/** Listing profile only — never changes scopes or invokeTool entitlement. */
export type McpToolProfile = "agent" | "full";

/** The four tools surfaced when `toolProfile === "agent"`. */
export const AGENT_PROFILE_TOOL_NAMES = [
  "whoami",
  "query",
  "batch",
  "describe_tools",
] as const;

export type BuildMcpServerDeps = {
  prisma: PrismaClient;
  isSystemAdmin?: boolean;
  /** Lets mutating tools broadcast; absent in headless/test construction. */
  socketService?: SocketService | null;
  /**
   * Effective listing profile (route computes: ?profile= → stored → "full").
   * Consumed ONLY by the tools/list filter.
   */
  toolProfile?: McpToolProfile;
};

/**
 * Spec 078 T067 — tool names a demo-sandbox connection may not invoke.
 *
 * A demo user CAN mint an assistant connection (the consent route
 * POST /internal/oauth-consent accepts the demo bearer — request.user is the
 * demo user, who is an OWNER of their PRO sandbox — and POST /oauth/token is
 * public), so the four sandbox rules must also hold at the tool surface.
 * The connection is bound to the sandbox workspace, so the only tools that
 * can act beyond the sandbox are the ones that make something publicly
 * reachable; there are no MCP tools for email, outbound webhooks,
 * subscriptions, or invitations (verified against the full tool registry).
 *
 * `publish_page` is refused even though its handler is a "coming soon" stub:
 * the gate must not depend on a stub staying a stub.
 */
const DEMO_RESTRICTED_TOOLS: ReadonlySet<string> = new Set([
  "publish_page",
  "forms_set_public",
]);

/**
 * A refused or failed invocation: the spec error the caller sees (`code`,
 * `message`, optional `details`) and what its audit row records.
 */
type Refusal = {
  code: McpErrorCode;
  message: string;
  details?: Record<string, unknown>;
  auditStatus: "error" | "forbidden" | "insufficient_scope";
  auditCode: string;
};

/**
 * The outcome of a single tool invocation through the unified `invokeTool`
 * pipeline. Both the direct `CallTool` path and `batch` consume this, so the
 * access gate, scope check, audit row and error mapping are applied
 * identically no matter where the call originates.
 */
type InvokeResult = { ok: true; data: unknown } | ({ ok: false } & Refusal);

/** Where a call came from: a direct `CallTool`, or an inner op of `batch`. */
type Via = "direct" | "batch" | "query";

/**
 * Carries a refusal that is already decided — a nested `batch`, or an atomic
 * batch aborting on an inner op — so its code and details reach the caller and
 * the audit row intact instead of being guessed again from the message.
 */
class OpRefusalError extends Error {
  constructor(public readonly refusal: Refusal) {
    super(refusal.message);
    this.name = "OpRefusalError";
  }
}

/** Map anything a gate check or a handler throws to its spec code and audit row. */
function classify(err: unknown): Refusal {
  if (err instanceof OpRefusalError) return err.refusal;
  if (err instanceof WorkspaceMcpDisabledError) {
    return { code: "MCP_DISABLED_WORKSPACE", message: err.message, auditStatus: "forbidden", auditCode: "MCP_DISABLED_WORKSPACE" };
  }
  if (err instanceof RoleMcpDisabledError) {
    return { code: "MCP_DISABLED_ROLE", message: err.message, auditStatus: "forbidden", auditCode: "MCP_DISABLED_ROLE" };
  }
  if (err instanceof ToolRevokedError) {
    return { code: "FORBIDDEN", message: err.message, auditStatus: "forbidden", auditCode: "TOOL_REVOKED" };
  }
  if (err instanceof InsufficientScopeError) {
    return { code: "INSUFFICIENT_SCOPE", message: err.message, auditStatus: "insufficient_scope", auditCode: err.required };
  }
  if (err instanceof McpServiceError) {
    return { code: err.code, message: err.message, details: err.details, auditStatus: "error", auditCode: err.code };
  }
  if (err instanceof McpPlanError) {
    return {
      code: err.code,
      message: err.message,
      details: err.details as Record<string, unknown> | undefined,
      auditStatus: "forbidden",
      auditCode: err.code,
    };
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    ((err as { code: unknown }).code === "PLAN_LIMIT_EXCEEDED" ||
      (err as { code: unknown }).code === "PLAN_CAPABILITY_REQUIRED")
  ) {
    const planErr = err as {
      code: "PLAN_LIMIT_EXCEEDED" | "PLAN_CAPABILITY_REQUIRED";
      message: string;
      details?: unknown;
    };
    return {
      code: planErr.code,
      message: planErr.message,
      details: planErr.details as Record<string, unknown> | undefined,
      auditStatus: "forbidden",
      auditCode: planErr.code,
    };
  }
  const message = err instanceof Error ? err.message : "Unknown error";
  // Translate common service errors to spec codes
  const lower = message.toLowerCase();
  let code: "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "INTERNAL" = "INTERNAL";
  if (lower.includes("not found") || lower.includes("do not have access")) code = "NOT_FOUND";
  else if (lower.includes("forbidden") || lower.includes("not authorized")) code = "FORBIDDEN";
  else if (lower.includes("required") || lower.includes("invalid")) code = "VALIDATION";
  return { code, message, auditStatus: "error", auditCode: code };
}

/** What `describe_tools` adds for a tool that the person's role does not allow. */
function refusedBy(reason: string | null): { allowed: false; reason: string } | Record<string, never> {
  return reason === null ? {} : { allowed: false, reason };
}

function contextTools(): ToolDefinition[] {
  return [
    {
      name: "whoami",
      description:
        "Return the connected user's identity and the workspace this connection is bound to.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const [user, workspace] = await Promise.all([
          ctx.prisma.user.findUnique({
            where: { id: ctx.connection.userId },
            select: { id: true, email: true, name: true },
          }),
          ctx.prisma.workspace.findUnique({
            where: { id: ctx.connection.workspaceId },
            select: { id: true, name: true, slug: true },
          }),
        ]);
        return {
          userId: user?.id ?? ctx.connection.userId,
          email: user?.email ?? null,
          name: user?.name ?? null,
          workspaceId: workspace?.id ?? ctx.connection.workspaceId,
          workspaceName: workspace?.name ?? null,
          workspaceSlug: workspace?.slug ?? null,
        };
      },
    },
    {
      name: "get_connected_workspace",
      description:
        "Return the workspace this connection is bound to, plus the scopes granted during the consent flow.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const workspace = await ctx.prisma.workspace.findUnique({
          where: { id: ctx.connection.workspaceId },
          select: { id: true, name: true, slug: true },
        });
        return {
          workspaceId: workspace?.id ?? ctx.connection.workspaceId,
          workspaceName: workspace?.name ?? null,
          workspaceSlug: workspace?.slug ?? null,
          grantedScopes: ctx.connection.scopes,
          connectedAt: ctx.connection.createdAt.toISOString(),
        };
      },
    },
  ];
}

export async function buildMcpServer(
  connection: ResolvedConnection,
  deps: BuildMcpServerDeps,
): Promise<Server> {
  const server = new Server(
    { name: "tellzm-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  // ─── Effective scopes ────────────────────────────────────
  //
  // The connection's stored `scopes` array is whatever the user granted at
  // consent time. Admin can tighten a plan retroactively — e.g. turn
  // `mcpAllowWriteScopes` off on the FREE tier — and existing connections
  // must lose their write tools immediately without being revoked. We
  // compute an "effective scopes" set on every request by intersecting the
  // stored scopes with what the current plan allows.
  const mcpLimits = await getMcpLimits(deps.prisma, connection.workspaceId);
  const effectiveScopes =
    !deps.isSystemAdmin && mcpLimits && mcpLimits.mcpAllowWriteScopes === false
      ? connection.scopes.filter((s) => s.endsWith(".read"))
      : connection.scopes;

  // Spec 078 T067 — is the connected user a demo user? Asked only when a
  // demo-restricted tool is about to run, and at most once per request (the
  // server is built per request): every other call pays no query for it.
  let demoLookup: Promise<boolean> | null = null;
  const isDemoConnection = (): Promise<boolean> => {
    demoLookup ??= deps.prisma.user
      .findUnique({ where: { id: connection.userId }, select: { isDemoUser: true } })
      .then((u) => u?.isDemoUser === true);
    return demoLookup;
  };

  const ctx: ToolContext = {
    prisma: deps.prisma,
    connection,
    socketService: deps.socketService ?? null,
  };

  const ownInstallation = isOwnInstallation();
  const allTools: ToolDefinition[] = [
    ...contextTools(),
    ...collectDomainToolDefinitions(ctx).filter((t) => !(ownInstallation && isHiddenMcpTool(t.name))),
  ];

  const toolsByName = new Map(allTools.map((t) => [t.name, t]));

  type DispatchOp = { tool: string; args: Record<string, unknown> };
  type DispatchResultRow = {
    tool: string;
    status: "ok" | "error";
    data?: unknown;
    error?: string;
    code?: string;
    details?: Record<string, unknown>;
  };

  const dispatchInputSchema = { ...DISPATCH_INPUT_SCHEMA };

  function parseDispatchArgs(raw: Record<string, unknown>, label: string): {
    ops: DispatchOp[];
    mode: "best_effort" | "atomic";
    dryRun: boolean;
  } {
    const ops = raw["operations"] as DispatchOp[];
    if (!Array.isArray(ops) || ops.length === 0) throw new Error("operations array is required");
    if (ops.length > 20) throw new Error(`Max 20 operations per ${label}`);
    return {
      ops,
      mode: raw["mode"] === "atomic" ? "atomic" : "best_effort",
      dryRun: raw["dry_run"] === true,
    };
  }

  async function dryRunOp(
    op: DispatchOp,
    via: Via,
  ): Promise<{ tool: string; valid: boolean; code?: string; error?: string }> {
    const tool = toolsByName.get(op.tool);
    if (!tool) return { tool: op.tool, valid: false, code: "NOT_FOUND", error: `Unknown tool: ${op.tool}` };
    if (via === "query" && !isReadTool(tool)) {
      return {
        tool: op.tool,
        valid: false,
        code: "FORBIDDEN",
        error: `Tool '${op.tool}' is not permitted through query (read-only dispatch); use batch for writes`,
      };
    }
    // The same gate a real run applies (nesting, workspace, role, revokedTools,
    // scope), via the shared checkAccess. Nothing executes, nothing is audited.
    try {
      await checkAccess(tool, via, op.args ?? {});
      return { tool: op.tool, valid: true };
    } catch (e) {
      const refusal = classify(e);
      return { tool: op.tool, valid: false, code: refusal.code, error: refusal.message };
    }
  }

  const batchTool: ToolDefinition = {
    name: "batch",
    description:
      "Execute multiple tool calls in a single request. Operations run sequentially against any registered tool (cross-module). Returns per-op {status, data|error}. `mode`: 'best_effort' (default — continue on error) or 'atomic' (abort on first error). `dry_run: true` validates tool names + scopes without executing. Max 20 operations per batch.",
    requiredScope: null,
    inputSchema: { ...dispatchInputSchema },
    handler: async (batchArgs) => {
      const { ops, mode, dryRun } = parseDispatchArgs(batchArgs, "batch");

      if (dryRun) {
        return {
          dry_run: true,
          operations: await Promise.all(ops.map((op) => dryRunOp(op, "batch"))),
        };
      }

      const results: DispatchResultRow[] = [];
      for (const op of ops) {
        // Every inner op runs through the same gated+audited pipeline as a
        // direct CallTool. `invokeTool` enforces the access gate (workspace /
        // role / revokedTools) and the scope check, snapshots versioned
        // entities, and writes one audit row for this op.
        const r = await invokeTool(op.tool, op.args ?? {}, "batch");
        if (r.ok) {
          results.push({ tool: op.tool, status: "ok", data: r.data });
        } else {
          // Abort with the op's own code and details, so a plan limit, a
          // revoked tool or a missing scope reaches the caller as itself. The
          // op's audit row already says why; batch's row says it aborted.
          if (mode === "atomic") {
            throw new OpRefusalError({ ...r, auditStatus: "error", auditCode: "BATCH_ABORTED" });
          }
          results.push({
            tool: op.tool,
            status: "error",
            error: r.message,
            code: r.code,
            ...(r.details ? { details: r.details } : {}),
          });
        }
      }

      return { results, total: results.length, succeeded: results.filter((r) => r.status === "ok").length };
    },
  };

  const queryTool: ToolDefinition = {
    name: "query",
    description:
      "Read-only multi-tool dispatch. Same shape as batch, but refuses any operation that is not a read (requiredScope ends in .read, or a known non-mutating context tool). Use batch for writes. Max 20 operations.",
    requiredScope: null,
    inputSchema: { ...dispatchInputSchema },
    handler: async (queryArgs) => {
      const { ops, mode, dryRun } = parseDispatchArgs(queryArgs, "query");

      if (dryRun) {
        return {
          dry_run: true,
          operations: await Promise.all(ops.map((op) => dryRunOp(op, "query"))),
        };
      }

      const results: DispatchResultRow[] = [];
      for (const op of ops) {
        const tool = toolsByName.get(op.tool);
        // Read-only guarantee: refuse anything that isn't a read (fail closed).
        // This mirrors isReadTool and is not routed through invokeTool, so a
        // client's write-through-query mistake is a plain refusal, not an
        // audited access denial. (checkAccess still enforces the gate + nesting
        // for the reads that do run, below.)
        if (!tool || !isReadTool(tool)) {
          const refusal: Refusal = tool
            ? {
                code: "FORBIDDEN",
                message: `Tool '${op.tool}' is not permitted through query (read-only dispatch); use batch for writes`,
                auditStatus: "error",
                auditCode: "QUERY_WRITE_REFUSED",
              }
            : { code: "NOT_FOUND", message: `Unknown tool: ${op.tool}`, auditStatus: "error", auditCode: "NOT_FOUND" };
          if (mode === "atomic") throw new OpRefusalError({ ...refusal, auditStatus: "error", auditCode: "BATCH_ABORTED" });
          results.push({ tool: op.tool, status: "error", error: refusal.message, code: refusal.code });
          continue;
        }
        const r = await invokeTool(op.tool, op.args ?? {}, "query");
        if (r.ok) {
          results.push({ tool: op.tool, status: "ok", data: r.data });
        } else {
          // Atomic abort keeps the op's own code + details; query's own audit
          // row reads as aborted, while the inner op's row keeps the reason.
          if (mode === "atomic") {
            throw new OpRefusalError({ ...r, auditStatus: "error", auditCode: "BATCH_ABORTED" });
          }
          results.push({
            tool: op.tool,
            status: "error",
            error: r.message,
            code: r.code,
            ...(r.details ? { details: r.details } : {}),
          });
        }
      }

      return { results, total: results.length, succeeded: results.filter((r) => r.status === "ok").length };
    },
  };

  const describeToolsTool: ToolDefinition = {
    name: "describe_tools",
    description:
      "Discover MCP tools the connection is entitled to. Optional `module` (catalogue module id) and `query` (substring match on name/description). Returns name, description, requiredScope, and inputSchema sufficient to build a batch/query op. Never returns a scope-forbidden tool; one that the user's role does not allow has `allowed: false` and the reason.",
    requiredScope: null,
    inputSchema: {
      type: "object",
      properties: {
        module: {
          type: "string",
          description: "Catalogue module id (e.g. task, page, dataTable) or alias (tasks, pages)",
        },
        query: {
          type: "string",
          description: "Case-insensitive substring filter on tool name or description",
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const moduleFilter =
        typeof args["module"] === "string" && args["module"].trim()
          ? normalizeModuleId(args["module"])
          : null;
      const q =
        typeof args["query"] === "string" && args["query"].trim()
          ? args["query"].trim().toLowerCase()
          : null;

      const knownModuleIds = new Set(MODULE_CATALOG.map((m) => m.id));
      if (moduleFilter && moduleFilter !== "other" && !knownModuleIds.has(moduleFilter)) {
        // Unknown module id → empty match (not an error); keeps discovery fail-soft.
      }

      const closed = await toolsClosedTo(deps.prisma, connection);
      const tools = allTools
        .filter((t) => {
          if (t.requiredScope === null) {
            if (effectiveScopes.length === 0) return false;
          } else if (!effectiveScopes.includes(t.requiredScope)) {
            return false;
          }
          if (moduleFilter) {
            if (moduleIdForTool(t) !== moduleFilter) return false;
          }
          if (q) {
            const hay = `${t.name} ${t.description}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .map((t) => ({
          name: t.name,
          description: t.description,
          requiredScope: t.requiredScope,
          inputSchema: t.inputSchema,
          ...refusedBy(closed(t.name)),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      return { tools };
    },
  };

  allTools.push(batchTool, queryTool, describeToolsTool);
  toolsByName.set(batchTool.name, batchTool);
  toolsByName.set(queryTool.name, queryTool);
  toolsByName.set(describeToolsTool.name, describeToolsTool);

  // ─── Unified invocation pipeline ─────────────────────────
  //
  // Every tool call — whether it arrives as a direct `CallTool` or as an inner
  // operation of `batch` — goes through here, so the admin access gate
  // (`assertMcpAccess`: workspace MCP master-switch + per-role `use_mcp_tools`
  // + per-connection `revokedTools`), the scope check, the versioned-entity
  // snapshot, the audit row and the error mapping are applied exactly once and
  // identically. Before this, `batch` ran inner ops with only a scope check,
  // so a revoked/role-/workspace-disabled tool still executed and never
  // appeared in the audit log, and plan errors lost their codes.
  //
  // `checkAccess` is the gate itself, shared with `batch`'s dry run. An inner
  // op may not be `batch`: nesting would multiply the 20-op cap per level
  // while the rate limiter counts the whole request once.
  async function checkAccess(tool: ToolDefinition, via: Via, args: Record<string, unknown>): Promise<void> {
    if (via !== "direct" && (tool.name === batchTool.name || tool.name === queryTool.name)) {
      throw new OpRefusalError({
        code: "VALIDATION",
        message: "A batch or query operation cannot dispatch another batch or query",
        auditStatus: "error",
        auditCode: "NESTED_BATCH",
      });
    }
    // Admin-controlled access gate: workspace master switch +
    // per-role use_mcp_tools + per-connection revokedTools.
    await assertMcpAccess(deps.prisma, {
      userId: connection.userId,
      workspaceId: connection.workspaceId,
      toolName: tool.name,
      revokedTools: connection.revokedTools,
    });
    if (tool.requiredScope === null) requireAnyScope(effectiveScopes);
    else requireScope(effectiveScopes, tool.requiredScope);
    // The assistant may do nothing the person who connected it may not.
    const refused = await toolRefusal(deps.prisma, connection, tool.name, args);
    if (refused) {
      throw new OpRefusalError({
        code: "FORBIDDEN",
        message: refused.message,
        details: { tool: tool.name, ...(refused.capability ? { capability: refused.capability } : {}) },
        auditStatus: "forbidden",
        auditCode: refused.reason,
      });
    }
    // Spec 078 T067 — the demo-sandbox wall at the tool surface: a typed
    // refusal carrying the standard message, audited as
    // FORBIDDEN/DEMO_RESTRICTED. It runs after the workspace, role, revoked
    // tool and scope gates, so a call those gates refuse is audited under its
    // own reason; a direct call, a batch step and a dry run all pass through
    // this function and get the same answer.
    if (DEMO_RESTRICTED_TOOLS.has(tool.name) && (await isDemoConnection())) {
      throw new OpRefusalError({
        code: "FORBIDDEN",
        message: "This action is not available in the demo.",
        details: { tool: tool.name, reason: "DEMO_RESTRICTED" },
        auditStatus: "forbidden",
        auditCode: "DEMO_RESTRICTED",
      });
    }
  }

  const invokeTool = (name: string, args: Record<string, unknown>, via: Via): Promise<InvokeResult> =>
    rightAlarm.run(`tool ${name}`, () => runTool(name, args, via));

  async function runTool(name: string, args: Record<string, unknown>, via: Via): Promise<InvokeResult> {
    const tool = toolsByName.get(name);
    if (!tool) {
      return { ok: false, code: "NOT_FOUND", message: `Unknown tool: ${name}`, auditStatus: "error", auditCode: "NOT_FOUND" };
    }

    const started = Date.now();
    const auditBase = {
      connectionId: connection.id,
      userId: connection.userId,
      workspaceId: connection.workspaceId,
      assistantVendor: connection.oauthClient.vendor,
      toolName: name,
      params: args,
    };
    try {
      await checkAccess(tool, via, args);
      // Images are only deliverable on a direct call (the batch/query paths
      // serialize results as JSON). Tell the handler, so it can skip reading
      // bytes that would only be thrown away.
      // A page version a live write forces records the assistant as its source (spec 079, m4).
      const data = await withWriteSource("MCP", () =>
        tool.handler(args, { ...ctx, purpose: isReadTool(tool) ? "read" : "change", ...(via === "direct" ? {} : { canReturnImages: false }) }),
      );
      // Auto-snapshot any versioned-entity mutation (best-effort; the helper
      // swallows its own errors). Awaited so the snapshot row lands before the
      // invocation log.
      await maybeSnapshotAfterMcpTool(deps.prisma, name, args, connection.userId);
      await recordInvocation(deps.prisma, {
        ...auditBase,
        resultStatus: "ok",
        durationMs: Date.now() - started,
      });
      return { ok: true, data };
    } catch (err) {
      const refusal = classify(err);
      await recordInvocation(deps.prisma, {
        ...auditBase,
        resultStatus: refusal.auditStatus,
        errorCode: refusal.auditCode,
        durationMs: Date.now() - started,
      });
      return { ok: false, ...refusal };
    }
  }

  // ─── MCP list-tools handler ──────────────────────────────
  //
  // Filter out tools for which the connection lacks the required scope so the
  // client doesn't advertise tools it cannot use. Context tools (requiredScope
  // null) are always visible as long as at least one scope is granted.
  // When the effective listing profile is "agent", further narrow to the four
  // agent-profile tools (AFTER the scope filter). Profile never affects
  // invokeTool entitlement — only what tools/list returns.
  const listingProfile: McpToolProfile = deps.toolProfile === "agent" ? "agent" : "full";
  const agentNameSet = new Set<string>(AGENT_PROFILE_TOOL_NAMES);

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: allTools
      .filter((t) => {
        if (t.requiredScope === null) {
          if (effectiveScopes.length === 0) return false;
        } else if (!effectiveScopes.includes(t.requiredScope)) {
          return false;
        }
        if (listingProfile === "agent" && !agentNameSet.has(t.name)) return false;
        return true;
      })
      .map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
  }));

  // ─── MCP call-tool handler ───────────────────────────────

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const sent = (request.params.arguments ?? {}) as Record<string, unknown>;
    // Assistants read complete addresses; what they write back is stored as a path again.
    const args = getPort("files").storesPaths ? withFilePaths(sent) : sent;
    // Single gated+audited path (see invokeTool): gate → scope → handler →
    // snapshot → audit → error mapping. The direct call and every batch op are
    // the same here.
    const r = await invokeTool(name, args, "direct");
    if (r.ok) {
      // A tool may attach images (see `withImages`); they are delivered as real
      // MCP image blocks after the JSON text, and only on a direct call — the
      // batch/query paths serialize `data` as JSON, which never carries them.
      const images = takeImages(r.data);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(withAbsoluteFileUrls(r.data), null, 2),
          },
          ...images.map((img) => ({
            type: "image" as const,
            data: img.data,
            mimeType: img.mimeType,
          })),
        ],
      };
    }
    return mcpError(
      r.code,
      r.message,
      r.details ? { details: r.details } : undefined,
    );
  });

  return server;
}
