/**
 * Fine-grained scope enforcement for MCP tools.
 * The fixed scope set is pinned in spec.md §Clarifications (Q2) and
 * contracts/mcp-tools.md.
 */
import type { PrismaClient } from "@prisma/client";
import { InsufficientScopeError } from "../../lib/mcp-errors.js";
import { hasCapability } from "../permission-resolver.service.js";

export const SCOPES = [
  "tasks.read",
  "tasks.write",
  "projects.read",
  "projects.write",
  "routines.read",
  "routines.write",
  "datapoints.read",
  "datapoints.write",
  "base.read",
  "base.write",
  "reports.read",
  "reports.write",
  "gtd.read",
  "gtd.write",
  "space.read",
  "space.write",
  "pages.read",
  "pages.write",
  "forms.read",
  "forms.write",
  // Calendars + sub-calendars + access grants + entity memberships (055).
  "calendar.read",
  "calendar.write",
  // Composable Apps over platform primitives (056).
  "apps.read",
  "apps.write",
  // Teams (019) + team membership.
  "teams.read",
  "teams.write",
  // Diagram and Whiteboard Blocks (057).
  "diagrams.read",
  "diagrams.write",
  // Audit / history reads — workspace activity, record activity, MCP invocation
  // history. Always read-only; intentionally split from per-domain read scopes
  // so a connection can grant audit visibility without write-anything power.
  "audit.read",
] as const;

export type Scope = (typeof SCOPES)[number];

export function isScope(s: string): s is Scope {
  return (SCOPES as readonly string[]).includes(s);
}

/**
 * Null-scope context/discovery tools that are non-mutating and therefore
 * permitted through the agent-profile `query` dispatch (research R2 / FR-010).
 * Everything else with `requiredScope: null` fails closed (includes mutating
 * workspace helpers like `create_workspace_role` and read-ish helpers that
 * never took a `.read` scope — they stay reachable via `batch`).
 *
 * R2 audit (077, T003): every scoped tool in `tools/*.ts` uses a
 * `<domain>.read` / `<domain>.write` scope (plus `audit.read`). No genuinely
 * read-only tool is gated by a non-`.read` scope, so no extra allow-list
 * entries were required.
 */
export const QUERY_READ_CONTEXT_TOOLS = [
  "whoami",
  "get_connected_workspace",
  "describe_tools",
] as const;

/**
 * True iff `tool` may run through the read-only `query` dispatcher.
 * Fail-closed: unknown / null-scope non-allowlisted / write-scoped → false.
 */
export function isReadTool(tool: {
  name: string;
  requiredScope: string | null;
}): boolean {
  if (typeof tool.requiredScope === "string" && tool.requiredScope.endsWith(".read")) {
    return true;
  }
  if (tool.requiredScope === null) {
    return (QUERY_READ_CONTEXT_TOOLS as readonly string[]).includes(tool.name);
  }
  return false;
}

/**
 * Throw InsufficientScopeError unless `granted` contains `required`.
 * Tool handlers call this at the top of their body; the plugin layer
 * catches and serialises the error into an MCP envelope.
 */
export function requireScope(granted: string[], required: Scope): void {
  if (!granted.includes(required)) {
    throw new InsufficientScopeError(required);
  }
}

/**
 * Convenience for tools that need "at least one scope" (e.g. whoami).
 */
export function requireAnyScope(granted: string[]): void {
  if (granted.length === 0) {
    throw new InsufficientScopeError("any");
  }
}

export class ToolRevokedError extends Error {
  constructor(public readonly toolName: string) {
    super(`Tool '${toolName}' has been revoked by the workspace admin`);
    this.name = "ToolRevokedError";
  }
}

export function checkToolRevocation(revokedTools: string[] | undefined, toolName: string): void {
  if (revokedTools && revokedTools.includes(toolName)) {
    throw new ToolRevokedError(toolName);
  }
}

export function checkResourceFilter(
  resourceFilter: { type: string; ids: string[] } | null | undefined,
  resourceType: string,
  resourceId: string | undefined,
): void {
  if (!resourceFilter || !resourceId) return;
  if (resourceFilter.type !== resourceType) return;
  if (!resourceFilter.ids.includes(resourceId)) {
    throw new InsufficientScopeError(`${resourceType}:${resourceId}`);
  }
}

// ─── Admin-controlled MCP gating (workspace MCP policy) ────────────────────
//
// Two-layer gate evaluated on every tool invocation:
//
//   Layer 1: Workspace.mcpEnabled — master switch managed by workspace admin
//     via Settings → MCP Access.
//   Layer 2: per-role `use_mcp_tools` capability — already part of the
//     granular permissions system (feature 035) and seeded in
//     BUILT_IN_ROLE_DEFAULTS for every built-in role.
//
// Layer 3 (per-connection AssistantConnection.revokedTools, feature 048) is
// the user-level opt-out and remains in `checkToolRevocation` above. The
// composed `assertMcpAccess` runs all three in order so callers in
// `mcp-server.ts` only have to invoke one helper.

export class WorkspaceMcpDisabledError extends Error {
  constructor() {
    super(
      "MCP access is disabled for this workspace by the workspace administrator",
    );
    this.name = "WorkspaceMcpDisabledError";
  }
}

export class RoleMcpDisabledError extends Error {
  constructor() {
    super(
      "Your workspace role does not permit MCP access. Contact your administrator",
    );
    this.name = "RoleMcpDisabledError";
  }
}

export async function assertWorkspaceMcpEnabled(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<void> {
  // R5: a soft-deleted workspace answers exactly like a disabled one — its
  // members hold no MCP access.
  // (findUnique by id, with deletedAt read from the row: the lookup shape the
  // callers' test doubles already provide.)
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { mcpEnabled: true, deletedAt: true },
  });
  if (!ws || !ws.mcpEnabled || ws.deletedAt != null) throw new WorkspaceMcpDisabledError();
}

export async function assertUserMcpCapability(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<void> {
  const ok = await hasCapability(prisma, userId, workspaceId, "use_mcp_tools");
  if (!ok) throw new RoleMcpDisabledError();
}

export async function assertMcpAccess(
  prisma: PrismaClient,
  ctx: {
    userId: string;
    workspaceId: string;
    toolName: string;
    revokedTools?: string[];
  },
): Promise<void> {
  await assertWorkspaceMcpEnabled(prisma, ctx.workspaceId);
  await assertUserMcpCapability(prisma, ctx.userId, ctx.workspaceId);
  checkToolRevocation(ctx.revokedTools, ctx.toolName);
}
