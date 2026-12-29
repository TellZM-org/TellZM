/**
 * Assembles MCP domain tool modules. Shared by `buildMcpServer` and the skill
 * reference generator so both see the same names / schemas / scopes (077).
 *
 * Context tools (`whoami`, `get_connected_workspace`) and the cross-cutting
 * dispatch tools (`batch`, `query`, `describe_tools`) are registered with live
 * handlers inside `buildMcpServer`. The generator re-declares their metadata
 * via `metaToolDefinitions()` so references stay complete.
 */
import type { ToolContext, ToolDefinition } from "./tools/types.js";
import { getProjectsTools } from "./tools/projects.tools.js";
import { getTasksTools } from "./tools/tasks.tools.js";
import { getRoutinesTools } from "./tools/routines.tools.js";
import { getDatapointsTools } from "./tools/datapoints.tools.js";
import { getBaseTools } from "./tools/base.tools.js";
import { getProcessTools } from "./tools/process.tools.js";
import { getReportsTools } from "./tools/reports.tools.js";
import { getGtdTools } from "./tools/gtd.tools.js";
import { getSpacesTools } from "./tools/spaces.tools.js";
import { getSpaceMediaTools } from "./tools/space-media.tools.js";
import { getWorkspaceTools } from "./tools/workspace.tools.js";
import { getPageTools } from "./tools/pages.tools.js";
import { getWikiTools } from "./tools/wiki.tools.js";
import { getFormTools } from "./tools/form.tools.js";
import { getFormProcessTools } from "./tools/form-process.tools.js";
import { getCalendarTools } from "./tools/calendar.tools.js";
import { getAppsTools } from "./tools/apps.tools.js";
import { getTeamsTools } from "./tools/teams.tools.js";
import { getDiagramsTools } from "./tools/diagrams.tools.js";
import { getDiagramFolderTools } from "./tools/diagram-folders.tools.js";
import { getAuditTools } from "./tools/audit.tools.js";
import { getVersionsTools } from "./tools/versions.tools.js";

export const DISPATCH_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    operations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          tool: { type: "string", description: "Tool name to call" },
          args: { type: "object", description: "Arguments for the tool" },
        },
        required: ["tool", "args"],
      },
      description: "Array of { tool, args } operations (max 20)",
    },
    mode: {
      type: "string",
      enum: ["best_effort", "atomic"],
      description: "atomic aborts on first error",
    },
    dry_run: {
      type: "boolean",
      description: "Validate tool names + scopes, do not execute",
    },
  },
  required: ["operations"],
  additionalProperties: false,
};

/** Domain modules only (no context / batch / query / describe_tools). */
export function collectDomainToolDefinitions(ctx: ToolContext): ToolDefinition[] {
  const allTools: ToolDefinition[] = [
    ...getProjectsTools(),
    ...getTasksTools(),
    ...getRoutinesTools(),
    ...getDatapointsTools(),
    ...getBaseTools(),
    ...getProcessTools(),
    ...getReportsTools(),
    ...getGtdTools(),
    ...getSpacesTools(),
    ...getSpaceMediaTools(),
    ...getWorkspaceTools(),
    ...getPageTools(),
    ...getWikiTools(),
    ...getFormTools(),
    ...getFormProcessTools(),
    ...getCalendarTools(),
    ...getAppsTools(),
    ...getTeamsTools(),
    ...getDiagramsTools(),
    ...getDiagramFolderTools(),
    ...getAuditTools(),
    ...getVersionsTools(ctx),
  ];

  // Strip any module-local `batch` so the cross-cutting one is authoritative.
  for (let i = allTools.length - 1; i >= 0; i--) {
    if (allTools[i]!.name === "batch") allTools.splice(i, 1);
  }
  return allTools;
}

/**
 * Metadata for context + dispatch tools. Keep descriptions/schemas in sync
 * with the live registrations in `mcp-server.ts`.
 */
export function metaToolDefinitions(): ToolDefinition[] {
  const noop = async (): Promise<Record<string, never>> => ({});
  return [
    {
      name: "whoami",
      description:
        "Return the connected user's identity and the workspace this connection is bound to.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: noop,
    },
    {
      name: "get_connected_workspace",
      description:
        "Return the workspace this connection is bound to, plus the scopes granted during the consent flow.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: noop,
    },
    {
      name: "batch",
      description:
        "Execute multiple tool calls in a single request. Operations run sequentially against any registered tool (cross-module). Returns per-op {status, data|error}. `mode`: 'best_effort' (default — continue on error) or 'atomic' (abort on first error). `dry_run: true` validates tool names + scopes without executing. Max 20 operations per batch.",
      requiredScope: null,
      inputSchema: { ...DISPATCH_INPUT_SCHEMA },
      handler: noop,
    },
    {
      name: "query",
      description:
        "Read-only multi-tool dispatch. Same shape as batch, but refuses any operation that is not a read (requiredScope ends in .read, or a known non-mutating context tool). Use batch for writes. Max 20 operations.",
      requiredScope: null,
      inputSchema: { ...DISPATCH_INPUT_SCHEMA },
      handler: noop,
    },
    {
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
      handler: noop,
    },
  ];
}

/** Full catalogue for the reference generator / drift test. */
export function collectAllToolDefinitionsForReference(ctx: ToolContext): ToolDefinition[] {
  return [...metaToolDefinitions(), ...collectDomainToolDefinitions(ctx)];
}

/** Stub ToolContext for offline generation / drift tests (no live DB). */
export function stubToolContext(): ToolContext {
  return {
    prisma: {} as ToolContext["prisma"],
    connection: {
      id: "gen",
      userId: "gen",
      workspaceId: "gen",
      oauthClientId: "gen",
      scopes: [],
      workspacePolicyMode: null,
      workspacePolicyIds: [],
      createdAt: new Date(0),
      accessTokenExpiresAt: new Date(0),
      revokedAt: null,
      accessTokenHash: "",
      refreshTokenHash: "",
      refreshTokenExpiresAt: null,
      lastUsedAt: null,
      label: null,
      resourceFilter: null,
      revokedTools: [],
      toolProfile: null,
      oauthClient: { vendor: "gen", name: "gen" },
    },
    socketService: null,
  };
}
