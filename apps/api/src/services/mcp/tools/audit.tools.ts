/**
 * Audit / history MCP tools (audit.read scope).
 *
 *   list_workspace_activity   — task-level ActivityLog rows in this workspace
 *   list_record_activity      — BaseRecordActivity rows for a record or table
 *   list_mcp_invocations      — MCPToolInvocation history scoped to this workspace
 *
 * All read-only. The scope is split off from per-domain reads so an assistant
 * can be granted audit visibility without write-anything power.
 */
import type { Prisma } from "@prisma/client";
import { getProjectAccess, hideClosed, taskWhere } from "../../project-access/index.js";
import { listInvocations } from "../audit.js";
import { tableOpens } from "../../base/table-access.js";
import type { ToolDefinition } from "./types.js";
import { stringArg } from "./types.js";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

function clampLimit(args: Record<string, unknown>): number {
  const v = typeof args["limit"] === "number" ? (args["limit"] as number) : DEFAULT_LIMIT;
  return Math.min(Math.max(1, v), MAX_LIMIT);
}

export function getAuditTools(): ToolDefinition[] {
  return [
    {
      name: "list_workspace_activity",
      description:
        "Read task-level activity-log entries across the connected workspace. Each row records a state change (status, assignee, due-date, comment, etc.) with before/after JSON snapshots when applicable. Filters: actorId, taskId, type (e.g. 'task.created', 'task.status_changed'), since (ISO timestamp). Entries about a project the user cannot open come without content (closed: true). Returns newest-first.",
      requiredScope: "audit.read",
      inputSchema: {
        type: "object",
        properties: {
          actorId: { type: "string", description: "Filter by user who performed the action" },
          taskId: { type: "string", description: "Filter to one task" },
          type: { type: "string", description: "Filter by activity type" },
          since: { type: "string", description: "ISO timestamp lower bound" },
          limit: { type: "number", description: `Max rows (default ${DEFAULT_LIMIT}, hard max ${MAX_LIMIT})` },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const limit = clampLimit(args);
        const actorId = stringArg(args, "actorId");
        const taskId = stringArg(args, "taskId");
        const type = stringArg(args, "type");
        const since = stringArg(args, "since");

        const { userId, workspaceId } = ctx.connection;
        const access = await getProjectAccess(ctx.prisma, userId, workspaceId);
        const where: Prisma.ActivityLogWhereInput = {
          // One closed task answers like one that does not exist. In the list of all, its entries stay without content.
          task: taskId ? taskWhere(access, { assigned: true }, { id: taskId }) : { workspaceId },
        };
        if (actorId) where.actorId = actorId;
        if (type) where.type = type;
        if (since) {
          const d = new Date(since);
          if (Number.isNaN(d.getTime())) throw new Error("since must be a valid ISO timestamp");
          where.createdAt = { gte: d };
        }

        const rows = await ctx.prisma.activityLog.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: limit,
          select: {
            id: true,
            taskId: true,
            actorId: true,
            type: true,
            before: true,
            after: true,
            createdAt: true,
            task: { select: { projectId: true } },
          },
        });
        const nothing = { before: null, after: null };
        const items = hideClosed(
          access,
          rows,
          (row) => ({ projectId: row.task.projectId, taskId: row.taskId }),
          (row) => ({ ...row, ...nothing, taskId: null, closed: true }),
        ).map(({ task: _task, ...row }) => ({
          ...row,
          // From which project to which: one of them can be closed to the reader.
          ...(row.type === "moved_project" && !access.all ? nothing : {}),
        }));
        return { items, total: items.length, limit };
      },
    },

    {
      name: "list_record_activity",
      description:
        "Read base-record activity history (record.created, record.field_updated, record.deleted, record.restored, record.bulk_imported). Pass recordId for one record's history or tableId for the whole table. since narrows by timestamp. Returns newest-first.",
      requiredScope: "audit.read",
      inputSchema: {
        type: "object",
        properties: {
          recordId: { type: "string" },
          tableId: { type: "string" },
          verb: { type: "string", description: "Filter by activity verb" },
          since: { type: "string", description: "ISO timestamp lower bound" },
          limit: { type: "number" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const limit = clampLimit(args);
        const recordId = stringArg(args, "recordId");
        const tableId = stringArg(args, "tableId");
        const verb = stringArg(args, "verb");
        const since = stringArg(args, "since");

        if (!recordId && !tableId) throw new Error("recordId or tableId is required");

        if (tableId) {
          const t = await ctx.prisma.baseTable.findFirst({
            where: { id: tableId, workspaceId: ctx.connection.workspaceId },
            select: { id: true },
          });
          if (!t || !(await tableOpens(ctx.prisma, ctx.connection.userId, tableId))) throw new Error("Table not found");
        }
        if (recordId) {
          const r = await ctx.prisma.baseRecord.findFirst({
            where: { id: recordId },
            include: { table: { select: { workspaceId: true } } },
          });
          if (!r || r.table.workspaceId !== ctx.connection.workspaceId || !(await tableOpens(ctx.prisma, ctx.connection.userId, r.tableId))) {
            throw new Error("Record not found");
          }
        }

        const where: Record<string, unknown> = {};
        if (recordId) where["recordId"] = recordId;
        else if (tableId) where["record"] = { tableId };
        if (verb) where["verb"] = verb;
        if (since) {
          const d = new Date(since);
          if (Number.isNaN(d.getTime())) throw new Error("since must be a valid ISO timestamp");
          where["createdAt"] = { gte: d };
        }

        const rows = await ctx.prisma.baseRecordActivity.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: limit,
          select: {
            id: true,
            recordId: true,
            actorId: true,
            verb: true,
            meta: true,
            createdAt: true,
          },
        });
        return { items: rows, total: rows.length, limit };
      },
    },

    {
      name: "list_mcp_invocations",
      description:
        "Read the MCP-tool-invocation audit trail for this workspace — every tool call from every connected assistant, with toolName, paramsSummary, resultStatus (ok|error|insufficient_scope), errorCode, and durationMs. Filters: toolName, resultStatus, connectionId, assistantVendor, since. Without the right to view the audit log only the user's own calls are returned, and `onlyOwnCalls` is true. Parameters about projects the user cannot open are left out. Returns newest-first.",
      requiredScope: "audit.read",
      inputSchema: {
        type: "object",
        properties: {
          toolName: { type: "string" },
          resultStatus: { type: "string", enum: ["ok", "error", "insufficient_scope"] },
          connectionId: { type: "string" },
          assistantVendor: { type: "string" },
          since: { type: "string", description: "ISO timestamp lower bound" },
          limit: { type: "number" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const limit = clampLimit(args);
        const toolName = stringArg(args, "toolName");
        const resultStatus = stringArg(args, "resultStatus");
        const connectionId = stringArg(args, "connectionId");
        const assistantVendor = stringArg(args, "assistantVendor");
        const since = stringArg(args, "since");

        const where: Omit<Prisma.MCPToolInvocationWhereInput, "workspaceId"> = {};
        if (toolName) where.toolName = toolName;
        if (resultStatus) where.resultStatus = resultStatus;
        if (connectionId) where.connectionId = connectionId;
        if (assistantVendor) where.assistantVendor = assistantVendor;
        if (since) {
          const d = new Date(since);
          if (Number.isNaN(d.getTime())) throw new Error("since must be a valid ISO timestamp");
          where.createdAt = { gte: d };
        }

        const { userId: readerId, workspaceId } = ctx.connection;
        const { items, onlyOwnCalls } = await listInvocations(ctx.prisma, { readerId, workspaceId }, where, limit);
        return { items, total: items.length, limit, onlyOwnCalls };
      },
    },
  ];
}
