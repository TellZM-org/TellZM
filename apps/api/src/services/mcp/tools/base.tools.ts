/**
 * MCP tools for the dynamic data tables (feature 029).
 *
 * Read scope: list_base_tables, get_base_table, list_base_records, get_base_record,
 *             query_base_records.
 * Write scope: create_base_table, create_base_field, create_base_record,
 *              update_base_record, delete_base_record.
 *
 * Every tool delegates to the existing service layer so the same workspace
 * permission gates that the web UI uses apply automatically. The connection's
 * workspaceId is the only workspace these tools can touch.
 */
import * as tableService from "../../base/base-table.service.js";
import { throwMcpIfPlanError } from "../errors.js";
import * as fieldService from "../../base/base-field.service.js";
import * as recordService from "../../base/base-record.service.js";
import * as viewService from "../../base/base-view.service.js";
import * as crossEntityService from "../../base/cross-entity.service.js";
import { getSystemAdapter } from "../../base/query-engine.js";
import type {
  BaseViewConfig,
  BaseViewPrivacy,
  BaseViewType,
  FieldType,
  FieldTypeConfig,
  FieldValue,
  FilterTree,
  SortSpec,
  SystemTableKey,
  ViewTypeConfig,
} from "@axon/shared-types";
import { csvCell } from "@axon/shared-types";
import type { ToolContext, ToolDefinition } from "./types.js";
import { stringArg, resolveCallerRole } from "./types.js";
import { assertBaseRecordInWorkspace, assertCrossEntityTargetInWorkspace } from "./tenancy.js";
import { assertTableWrite } from "./space-tenancy.js";
import { openTableIds } from "../../base/table-access.js";
import { spaceWriteRefusal } from "../../space/space-permissions.service.js";
import { InsufficientScopeError } from "../../../lib/mcp-errors.js";

function isWriteAllowed(workspaceId: string, connectionWorkspaceId: string): boolean {
  return workspaceId === connectionWorkspaceId;
}

/**
 * Spec 078 T223 (owner decision 2026-12-13): guests may not write data-table
 * records. The REST routes refuse them via requireRecordAccess minRole MEMBER;
 * the assistant tools must refuse the same way.
 */
async function assertNotWorkspaceGuest(ctx: ToolContext): Promise<void> {
  const caller = await resolveCallerRole(ctx);
  if (caller.role === "GUEST") {
    throw new Error("Forbidden: guests may not change data tables");
  }
}

/** Every data table that the arguments of a tool name, directly or by a record, field or view of it. */
async function namedTables({ prisma }: ToolContext, args: Record<string, unknown>): Promise<string[]> {
  const id = (key: string) => stringArg(args, key);
  const [recordId, fieldId, viewId] = [id("recordId"), id("fieldId"), id("viewId")];
  const [record, field, view] = await Promise.all([
    recordId ? prisma.baseRecord.findUnique({ where: { id: recordId }, select: { tableId: true } }) : null,
    fieldId ? prisma.baseField.findUnique({ where: { id: fieldId }, select: { tableId: true } }) : null,
    viewId ? prisma.baseView.findUnique({ where: { id: viewId }, select: { sourceKind: true, sourceId: true } }) : null,
  ]);
  const source = id("sourceKind") === "system" ? undefined : id("sourceId");
  const ofView = view?.sourceKind === "custom" ? view.sourceId : undefined;
  return [id("tableId"), source, record?.tableId, field?.tableId, ofView].filter((table) => table !== undefined);
}

/** Every tool of this file asks first whether the table is open to the person (services/base/table-access.ts). */
export function getBaseTools(): ToolDefinition[] {
  return baseTools().map((tool) => ({
    ...tool,
    handler: async (args, ctx) => {
      const named = new Set(await namedTables(ctx, args));
      const open = await openTableIds(ctx.prisma, ctx.connection.userId, named);
      if (open.size < named.size) throw new Error("Table not found");
      return tool.handler(args, ctx);
    },
  }));
}

function baseTools(): ToolDefinition[] {
  return [
    // ─── READ ───────────────────────────────────────────────

    {
      name: "list_base_tables",
      description:
        "List custom data tables in the connected workspace. Use this first to discover what tables exist before reading or writing records.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, ctx) => {
        const result = await tableService.listTables(ctx.prisma, ctx.connection.userId, ctx.connection.workspaceId);
        if ("error" in result) throw new Error(result.message);
        return {
          items: result.data.map((t) => ({
            id: t.id,
            name: t.name,
            description: t.description,
            recordCount: t.recordCount,
            primaryFieldId: t.primaryFieldId,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          })),
          total: result.data.length,
        };
      },
    },

    {
      name: "get_base_table",
      description:
        "Get one custom table's full schema (every field with its type and configuration). Required before reading or writing records so you know what fields exist. Relation fields have config.targetTableId (the linked table), config.cardinality ('single'|'multi'|'many_to_many'), and config.inverseFieldId (the corresponding field on the target table). For single/multi relations, set values directly via create/update_base_record. For many_to_many, use manage_record_links.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: { tableId: { type: "string" } },
        required: ["tableId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        if (!tableId) throw new Error("tableId is required");
        const result = await tableService.getTable(ctx.prisma, tableId);
        if ("error" in result) throw new Error(result.message);
        if (result.data.workspaceId !== ctx.connection.workspaceId) {
          throw new Error("Table not found");
        }
        return result.data;
      },
    },

    {
      name: "list_base_records",
      description:
        "List records from a custom table or a system table. For system tables pass sourceKind=system and sourceId=tasks|projects|routine_runs. For custom tables pass sourceKind=custom and the tableId returned by list_base_tables.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {
          sourceKind: { type: "string", enum: ["custom", "system"] },
          sourceId: { type: "string" },
          limit: { type: "number", description: "Max records (default 100, hard max 500)" },
          cursor: { type: "string" },
        },
        required: ["sourceKind", "sourceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const sourceKind = stringArg(args, "sourceKind");
        const sourceId = stringArg(args, "sourceId");
        if ((sourceKind !== "custom" && sourceKind !== "system") || !sourceId) {
          throw new Error("sourceKind must be custom or system, sourceId required");
        }
        const limit = typeof args["limit"] === "number" ? (args["limit"] as number) : 100;
        const cursor = stringArg(args, "cursor");

        if (sourceKind === "custom") {
          // Verify the custom table belongs to this workspace
          const t = await ctx.prisma.baseTable.findFirst({
            where: { id: sourceId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
            select: { id: true },
          });
          if (!t) throw new Error("Table not found");
          const result = await recordService.listRecords(
            ctx.prisma,
            { kind: "custom", id: sourceId },
            { cursor, limit },
          );
          if ("error" in result) throw new Error(result.message);
          return result.data;
        }

        // System source
        const adapter = getSystemAdapter(sourceId);
        if (!adapter) throw new Error(`Unknown system source: ${sourceId}`);
        const result = await adapter.list(ctx.prisma, {
          userId: ctx.connection.userId,
          workspaceId: ctx.connection.workspaceId,
          cursor,
          limit,
        });
        return { ...result, fields: adapter.getFields() };
      },
    },

    {
      name: "query_base_records",
      description:
        "Same as list_base_records but accepts a filter (compound AND of leaf conditions per field) so you can search records by value. Filter shape: { op: 'and', children: [{ fieldId, op, value }] }. Operators per field type are documented in the spec.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {
          sourceKind: { type: "string", enum: ["custom", "system"] },
          sourceId: { type: "string" },
          filter: { type: "object", description: "FilterTree { op: 'and', children: [...] }" },
          limit: { type: "number" },
          cursor: { type: "string" },
        },
        required: ["sourceKind", "sourceId", "filter"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const sourceKind = stringArg(args, "sourceKind");
        const sourceId = stringArg(args, "sourceId");
        const filter = args["filter"] as FilterTree | undefined;
        if ((sourceKind !== "custom" && sourceKind !== "system") || !sourceId || !filter) {
          throw new Error("sourceKind, sourceId and filter are required");
        }
        const limit = typeof args["limit"] === "number" ? (args["limit"] as number) : 100;
        const cursor = stringArg(args, "cursor");

        if (sourceKind === "custom") {
          const t = await ctx.prisma.baseTable.findFirst({
            where: { id: sourceId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
            select: { id: true },
          });
          if (!t) throw new Error("Table not found");
          const result = await recordService.listRecords(
            ctx.prisma,
            { kind: "custom", id: sourceId },
            { filter, cursor, limit },
          );
          if ("error" in result) throw new Error(result.message);
          return result.data;
        }
        const adapter = getSystemAdapter(sourceId);
        if (!adapter) throw new Error(`Unknown system source: ${sourceId}`);
        const result = await adapter.list(ctx.prisma, {
          userId: ctx.connection.userId,
          workspaceId: ctx.connection.workspaceId,
          filter,
          cursor,
          limit,
        });
        return { ...result, fields: adapter.getFields() };
      },
    },

    {
      name: "get_base_record",
      description:
        "Get one record by id from a custom table. Returns the full values map keyed by field id.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: { recordId: { type: "string" } },
        required: ["recordId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const recordId = stringArg(args, "recordId");
        if (!recordId) throw new Error("recordId is required");
        const result = await recordService.getRecord(ctx.prisma, recordId);
        if ("error" in result) throw new Error(result.message);
        // Verify the parent table belongs to this workspace
        const table = await ctx.prisma.baseTable.findFirst({
          where: {
            id: (result.data.sourceRef as { id: string }).id,
            workspaceId: ctx.connection.workspaceId,
          },
          select: { id: true },
        });
        if (!table) throw new Error("Record not found");
        return result.data;
      },
    },

    // ─── WRITE ──────────────────────────────────────────────

    {
      name: "create_base_table",
      description:
        "Create a new custom data table in the connected workspace. The server auto-creates a default 'Name' (text) primary field and a default 'All records' table view.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Table name (1-80 chars, unique per workspace)" },
          icon: { type: "string", description: "Optional lucide icon name" },
          description: { type: "string", description: "Optional description" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const name = stringArg(args, "name");
        if (!name) throw new Error("name is required");
        await assertNotWorkspaceGuest(ctx);
        const result = await tableService.createTable(ctx.prisma, {
          workspaceId: ctx.connection.workspaceId,
          name,
          icon: stringArg(args, "icon") ?? null,
          description: stringArg(args, "description") ?? null,
          createdById: ctx.connection.userId,
        });
        throwMcpIfPlanError(result);
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "create_base_field",
      description:
        "Add a field to an existing custom table. type must be one of text, long_text, rich_text, number, date, datetime, checkbox, select, multi_select, user, attachment, relation, checklist, url, email, formula. config must be the matching variant — e.g. { type: 'select', options: [{ id, label, color }] } or { type: 'relation', targetTableId, cardinality: 'single'|'multi'|'many_to_many' } or { type: 'formula', expression: '{Price}*{Qty}', returnType: 'number' }. Formula expressions use {Field Name} or @fieldId for refs and support functions like SUM, AVG, IF, CONCAT, TODAY (see helpers/formula.ts for the full catalogue) — formula cells are read-only. For many_to_many, links are stored in a junction table — use manage_record_links to create/list/delete links. For cross-entity relations (linking records to projects, tasks, or sections), set config.targetType to 'project', 'task', or 'section' — a system table will be auto-created for the inverse.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string" },
          name: { type: "string" },
          type: {
            type: "string",
            enum: [
              "text",
              "long_text",
              "number",
              "date",
              "datetime",
              "checkbox",
              "select",
              "multi_select",
              "user",
              "attachment",
              "relation",
              "checklist",
              "url",
              "email",
              "rich_text",
              "formula",
            ],
          },
          config: { type: "object" },
        },
        required: ["tableId", "name", "type", "config"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        const name = stringArg(args, "name");
        const type = stringArg(args, "type");
        const config = args["config"] as FieldTypeConfig | undefined;
        if (!tableId || !name || !type || !config) {
          throw new Error("tableId, name, type, and config are required");
        }
        // Workspace check
        const t = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!t) throw new Error("Table not found");
        await assertTableWrite(ctx, tableId, { kind: "structure" });
        const result = await fieldService.createField(ctx.prisma, tableId, {
          name,
          type: type as FieldType,
          config,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "create_base_record",
      description:
        "Insert a new record into a custom table. values is a map keyed by field id. Use get_base_table first to discover field ids and types. Value formats by type: text/long_text→string, number→number, date/datetime→ISO string, checkbox→boolean, select→option id string, multi_select→string[], relation(single)→target record id string, relation(multi)→string[] of record ids, relation(many_to_many)→use manage_record_links instead. Each value is type-checked strictly.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string" },
          values: { type: "object", description: "Map of fieldId → value" },
        },
        required: ["tableId", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        const values = args["values"] as Record<string, FieldValue> | undefined;
        if (!tableId || !values) throw new Error("tableId and values are required");
        const t = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!t) throw new Error("Table not found");
        await assertNotWorkspaceGuest(ctx);
        await assertTableWrite(ctx, tableId, { kind: "contribute" });
        const result = await recordService.createRecord(ctx.prisma, {
          tableId,
          values,
          createdById: ctx.connection.userId,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "update_base_record",
      description:
        "Patch fields on an existing record. The values map is shallow-merged — keys you pass are replaced, others left alone. Pass null to clear a field. For relation fields: single→pass target record id string, multi→pass string[] of record ids, many_to_many→use manage_record_links tool instead. Setting a relation value on one side automatically updates the inverse field on the linked record. WARNING — relation arrays REPLACE the full list: passing `[]` clears EVERY linked record AND cascades to remove the inverse link on each previously-linked record. To remove a single link without touching siblings, use `manage_record_links` with action='delete' (or 'create' to add one) — never pass an empty array unless you mean to clear all.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          recordId: { type: "string" },
          values: { type: "object", description: "Partial map of fieldId → new value" },
        },
        required: ["recordId", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const recordId = stringArg(args, "recordId");
        const values = args["values"] as Record<string, FieldValue> | undefined;
        if (!recordId || !values) throw new Error("recordId and values are required");
        // Workspace ownership check
        const existing = await ctx.prisma.baseRecord.findFirst({
          where: { id: recordId, deletedAt: null },
          include: { table: { select: { workspaceId: true } } },
        });
        if (!existing || existing.table.workspaceId !== ctx.connection.workspaceId) {
          throw new Error("Record not found");
        }
        await assertNotWorkspaceGuest(ctx);
        await assertTableWrite(ctx, existing.tableId, { kind: "edit", entryIds: [recordId] });
        const result = await recordService.patchRecord(ctx.prisma, recordId, values, {
          actorId: ctx.connection.userId,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "bulk_records",
      description:
        "Run up to 1,000 mixed create/update/delete operations on records in one custom table in a single call. operations is an array of { op: 'create', values } | { op: 'update', id, values } | { op: 'delete', id }. Each item runs sequentially and returns its own status — partial failures don't abort the batch. Use this for migrations, CSV-style imports, or bulk-edits triggered by an assistant. For more than 1,000 ops, page the calls. Operations on records that don't belong to the given tableId are rejected per-row.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string" },
          operations: {
            type: "array",
            description: "Up to 1,000 mixed ops on records in this table",
            items: {
              type: "object",
              properties: {
                op: { type: "string", enum: ["create", "update", "delete"] },
                id: { type: "string", description: "Required for update/delete" },
                values: { type: "object", description: "Required for create/update; map of fieldId → value" },
              },
              required: ["op"],
            },
          },
        },
        required: ["tableId", "operations"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        const operations = args["operations"] as
          | Array<
              | { op: "create"; values: Record<string, FieldValue> }
              | { op: "update"; id: string; values: Record<string, FieldValue> }
              | { op: "delete"; id: string }
            >
          | undefined;
        if (!tableId || !Array.isArray(operations)) {
          throw new Error("tableId and operations are required");
        }
        if (operations.length === 0) throw new Error("operations must not be empty");
        // MCP cap is tighter than the service cap (10k) to keep request latency reasonable.
        if (operations.length > 1000) throw new Error("Max 1,000 operations per bulk_records call");
        const t = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!t) throw new Error("Table not found");
        await assertNotWorkspaceGuest(ctx);
        const idsOf = (op: "update" | "delete"): string[] =>
          operations.flatMap((item) => (item.op === op ? [item.id] : []));
        await assertTableWrite(ctx, tableId, { kind: "contribute" });
        await assertTableWrite(ctx, tableId, { kind: "edit", entryIds: idsOf("update") });
        await assertTableWrite(ctx, tableId, { kind: "delete", entryIds: idsOf("delete") });
        const result = await recordService.bulkOperate(
          ctx.prisma,
          tableId,
          ctx.connection.userId,
          operations,
        );
        if ("error" in result) throw new Error(result.message);
        return {
          ...result.data,
          total: result.data.results.length,
          succeeded: result.data.results.filter((r) => r.status === "ok").length,
          failed: result.data.results.filter((r) => r.status === "error").length,
        };
      },
    },

    {
      name: "upsert_base_record",
      description:
        "Find-or-create a record by matching scalar field values. match is a map of fieldId → value; the server looks for a live record whose values strictly equal every match entry. If exactly one is found, it's patched with `values` (shallow merge, same semantics as update_base_record). If none, a new record is created with `{...match, ...values}`. If 2+ records match, the call fails with VALIDATION — narrow the match. Supported match types: text, number, date, datetime, url, email, select, user, checkbox. Array-valued fields (multi_select, relation, attachment, checklist) and rich_text cannot be used in match — use list_base_records + create/update separately for those. Returns `{ record, created: boolean }`.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string" },
          match: {
            type: "object",
            description: "Map of fieldId → scalar value used to find an existing record. AND of equals.",
          },
          values: {
            type: "object",
            description: "Map of fieldId → value to write. Merged with match on create; merged into the existing record on update.",
          },
        },
        required: ["tableId", "match", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        const match = args["match"] as Record<string, FieldValue> | undefined;
        const values = args["values"] as Record<string, FieldValue> | undefined;
        if (!tableId || !match || !values) {
          throw new Error("tableId, match, and values are required");
        }
        const t = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!t) throw new Error("Table not found");
        await assertNotWorkspaceGuest(ctx);
        await assertTableWrite(ctx, tableId, { kind: "contribute" });
        const result = await recordService.upsertRecord(ctx.prisma, {
          tableId,
          match,
          values,
          createdById: ctx.connection.userId,
          refuseUpdate: (recordId) =>
            spaceWriteRefusal(ctx.prisma, tableId, ctx.connection.userId, { kind: "edit", entryIds: [recordId] }),
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "delete_base_record",
      description:
        "Soft-delete a record. The record stays recoverable for 30 days via the web UI's restore action. Optional `cascade` modes: 'links' also hard-deletes every BaseRecordLink row touching this record (cleans many-to-many junction rows so inverse views don't show dangling pointers); 'none' (default) leaves links intact.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          recordId: { type: "string" },
          cascade: {
            type: "string",
            enum: ["none", "links"],
            description: "Default 'none'. 'links' also deletes BaseRecordLink rows touching this record.",
          },
        },
        required: ["recordId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const recordId = stringArg(args, "recordId");
        const cascade = stringArg(args, "cascade") ?? "none";
        if (!recordId) throw new Error("recordId is required");
        if (cascade !== "none" && cascade !== "links") {
          throw new Error("cascade must be 'none' or 'links'");
        }
        const existing = await ctx.prisma.baseRecord.findFirst({
          where: { id: recordId, deletedAt: null },
          include: { table: { select: { workspaceId: true } } },
        });
        if (!existing || existing.table.workspaceId !== ctx.connection.workspaceId) {
          throw new Error("Record not found");
        }
        if (!isWriteAllowed(existing.table.workspaceId, ctx.connection.workspaceId)) {
          throw new Error("Forbidden");
        }
        await assertNotWorkspaceGuest(ctx);
        await assertTableWrite(ctx, existing.tableId, { kind: "delete", entryIds: [recordId] });
        const result = await recordService.deleteRecord(ctx.prisma, recordId);
        if ("error" in result) throw new Error(result.message);
        let linksDeleted = 0;
        if (cascade === "links") {
          const deletion = await ctx.prisma.baseRecordLink.deleteMany({
            where: { OR: [{ sourceRecordId: recordId }, { targetRecordId: recordId }] },
          });
          linksDeleted = deletion.count;
        }
        return { ok: true, cascade, linksDeleted };
      },
    },

    {
      name: "export_base_table",
      description:
        "Export every live record of a custom table as JSON or CSV. format='json' (default) returns an array of {id, values, createdAt}. format='csv' returns a single CSV string with field names as headers and values stringified (objects/arrays JSON-encoded). Relation field values are resolved to the target record's primary field value (display label) by default — pass resolveRelations:false to emit raw record ids instead. Hard cap 10,000 rows per call — paginate via cursor for larger tables.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string" },
          format: { type: "string", enum: ["json", "csv"] },
          cursor: { type: "string", description: "Pagination cursor from a previous response" },
          limit: { type: "number", description: "Max records this page (default 1,000, hard cap 10,000)" },
          resolveRelations: { type: "boolean", description: "Default true. Set false to keep raw record ids in relation cells." },
        },
        required: ["tableId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        const format = (stringArg(args, "format") ?? "json") as "json" | "csv";
        if (!tableId) throw new Error("tableId is required");
        if (format !== "json" && format !== "csv") throw new Error("format must be json or csv");
        const limit = Math.min(typeof args["limit"] === "number" ? (args["limit"] as number) : 1000, 10_000);
        const cursor = stringArg(args, "cursor");
        const resolveRelations = args["resolveRelations"] !== false; // default true

        const table = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true, name: true },
        });
        if (!table) throw new Error("Table not found");

        const fields = await ctx.prisma.baseField.findMany({
          where: { tableId, deletedAt: null },
          orderBy: { position: "asc" },
          select: { id: true, name: true, type: true, config: true },
        });

        const records = await ctx.prisma.baseRecord.findMany({
          where: { tableId, deletedAt: null },
          orderBy: { createdAt: "asc" },
          take: limit + 1,
          ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
          select: { id: true, values: true, createdAt: true, updatedAt: true },
        });
        const hasMore = records.length > limit;
        const page = hasMore ? records.slice(0, limit) : records;
        const nextCursor = hasMore ? page[page.length - 1]!.id : null;

        // Build a relation-label map keyed by `<fieldId>:<targetId>` → label.
        // Only fetches when there are relation fields on this table and the
        // user hasn't opted out. Skips many_to_many (those resolve via
        // BaseRecordLink, not the values JSON).
        const relationLabels: Record<string, string> = {};
        if (resolveRelations) {
          const relFields = fields.filter((f) => f.type === "relation");
          // group target IDs per target table to do one query each
          const idsByTarget = new Map<string, { fieldIds: string[]; ids: Set<string> }>();
          for (const rf of relFields) {
            const cfg = rf.config as { type: "relation"; targetTableId?: string; cardinality?: string } | null;
            if (!cfg?.targetTableId) continue;
            if (cfg.cardinality === "many_to_many") continue;
            const slot = idsByTarget.get(cfg.targetTableId) ?? { fieldIds: [], ids: new Set<string>() };
            slot.fieldIds.push(rf.id);
            for (const r of page) {
              const v = (r.values as Record<string, unknown> | null)?.[rf.id];
              if (typeof v === "string") slot.ids.add(v);
              else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") slot.ids.add(x);
            }
            idsByTarget.set(cfg.targetTableId, slot);
          }
          for (const [targetTableId, slot] of idsByTarget) {
            if (slot.ids.size === 0) continue;
            const tt = await ctx.prisma.baseTable.findFirst({
              where: { id: targetTableId, workspaceId: ctx.connection.workspaceId },
              select: { primaryFieldId: true },
            });
            if (!tt?.primaryFieldId) continue;
            const targets = await ctx.prisma.baseRecord.findMany({
              where: { id: { in: Array.from(slot.ids) }, deletedAt: null },
              select: { id: true, values: true },
            });
            const labelById = new Map<string, string>();
            for (const t of targets) {
              const raw = (t.values as Record<string, unknown> | null)?.[tt.primaryFieldId];
              if (raw !== null && raw !== undefined && raw !== "") labelById.set(t.id, String(raw));
            }
            for (const fid of slot.fieldIds) {
              for (const [id, label] of labelById) relationLabels[`${fid}:${id}`] = label;
            }
          }
        }

        const resolveRelationCell = (fieldId: string, raw: unknown): unknown => {
          if (!resolveRelations) return raw;
          const one = (v: unknown): string | unknown => {
            if (typeof v !== "string") return v;
            return relationLabels[`${fieldId}:${v}`] ?? v;
          };
          if (Array.isArray(raw)) return raw.map(one);
          return one(raw);
        };

        const enrichValues = (values: Record<string, unknown>): Record<string, unknown> => {
          const out: Record<string, unknown> = { ...values };
          for (const f of fields) {
            if (f.type !== "relation") continue;
            if (f.id in out) out[f.id] = resolveRelationCell(f.id, out[f.id]);
          }
          return out;
        };

        if (format === "json") {
          return {
            tableId,
            tableName: table.name,
            fields: fields.map(({ config: _config, ...rest }) => rest),
            items: page.map((r) => ({
              id: r.id,
              values: enrichValues((r.values ?? {}) as Record<string, unknown>),
              createdAt: r.createdAt.toISOString(),
              updatedAt: r.updatedAt.toISOString(),
            })),
            total: page.length,
            nextCursor,
          };
        }

        // CSV — headers in field-position order, plus id/createdAt/updatedAt.
        const esc = (v: unknown): string => {
          if (v === null || v === undefined) return "";
          if (Array.isArray(v)) {
            return esc(v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(";"));
          }
          const s = typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);
          return csvCell(s);
        };
        const headers = ["id", ...fields.map((f) => f.name), "createdAt", "updatedAt"];
        const lines = [headers.map(esc).join(",")];
        for (const r of page) {
          const values = enrichValues((r.values ?? {}) as Record<string, unknown>);
          const row = [
            r.id,
            ...fields.map((f) => values[f.id]),
            r.createdAt.toISOString(),
            r.updatedAt.toISOString(),
          ];
          lines.push(row.map(esc).join(","));
        }
        return {
          tableId,
          tableName: table.name,
          format: "csv",
          csv: lines.join("\n"),
          total: page.length,
          nextCursor,
        };
      },
    },

    // ─── SCHEMA WRITE ──────────────────────────────────────────

    {
      name: "update_base_table",
      description:
        "Patch a custom table's metadata (name, icon, description, or primaryFieldId). Only the keys you pass are changed. name must be 1-80 chars and unique within the workspace (case-insensitive). primaryFieldId, if set, must reference a live field on this table.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string" },
          name: { type: "string" },
          icon: { type: "string" },
          description: { type: "string" },
          primaryFieldId: { type: "string" },
        },
        required: ["tableId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        if (!tableId) throw new Error("tableId is required");
        const t = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!t) throw new Error("Table not found");
        await assertTableWrite(ctx, tableId, { kind: "structure" });
        const patch: { name?: string; icon?: string | null; description?: string | null; primaryFieldId?: string } = {};
        if (typeof args["name"] === "string") patch.name = args["name"] as string;
        if (typeof args["icon"] === "string") patch.icon = args["icon"] as string;
        if (typeof args["description"] === "string") patch.description = args["description"] as string;
        if (typeof args["primaryFieldId"] === "string") patch.primaryFieldId = args["primaryFieldId"] as string;
        const result = await tableService.updateTable(ctx.prisma, tableId, patch);
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "delete_base_table",
      description:
        "Soft-delete a custom table. Cascade: the table, all its fields, all its records, and all its views are marked deletedAt in one transaction. Recoverable for 30 days via the web UI's restore action. System tables (e.g. GTD) cannot be deleted.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: { tableId: { type: "string" } },
        required: ["tableId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        if (!tableId) throw new Error("tableId is required");
        const t = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!t) throw new Error("Table not found");
        await assertTableWrite(ctx, tableId, { kind: "structure" });
        const result = await tableService.deleteTable(ctx.prisma, tableId);
        if ("error" in result) throw new Error(result.message);
        return { ok: true, ...result.data };
      },
    },

    {
      name: "update_base_field",
      description:
        "Patch a field's name, position, type, or config. Type/config changes run the same coercion pipeline as the web UI; for risky coercions that would quarantine records, the call returns a dry-run summary first — set `confirm: true` to apply. Pure name/position changes commit immediately. config must match the new type's schema (e.g. select → { type: 'select', options: [...] }).",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          fieldId: { type: "string" },
          name: { type: "string" },
          position: { type: "number" },
          type: {
            type: "string",
            enum: [
              "text", "long_text", "number", "date", "datetime", "checkbox",
              "select", "multi_select", "user", "attachment", "relation",
              "checklist", "url", "email", "rich_text", "formula",
            ],
          },
          config: { type: "object" },
          confirm: { type: "boolean", description: "Required to commit a type/config change that would coerce existing values" },
        },
        required: ["fieldId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const fieldId = stringArg(args, "fieldId");
        if (!fieldId) throw new Error("fieldId is required");
        // Ownership: field → table → workspace
        const f = await ctx.prisma.baseField.findFirst({
          where: { id: fieldId, deletedAt: null },
          include: { table: { select: { workspaceId: true } } },
        });
        if (!f || f.table.workspaceId !== ctx.connection.workspaceId) {
          throw new Error("Field not found");
        }
        await assertTableWrite(ctx, f.tableId, { kind: "structure" });
        const patch: {
          name?: string;
          position?: number;
          type?: FieldType;
          config?: FieldTypeConfig;
          confirm?: boolean;
        } = {};
        if (typeof args["name"] === "string") patch.name = args["name"] as string;
        if (typeof args["position"] === "number") patch.position = args["position"] as number;
        if (typeof args["type"] === "string") patch.type = args["type"] as FieldType;
        if (args["config"] !== undefined) patch.config = args["config"] as FieldTypeConfig;
        if (typeof args["confirm"] === "boolean") patch.confirm = args["confirm"] as boolean;
        const result = await fieldService.updateField(ctx.prisma, fieldId, patch);
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "delete_base_field",
      description:
        "Soft-delete a field from a custom table. The column is hidden from views and queries; stored values stay on disk for recovery. System fields (`isSystem: true`) cannot be deleted. The primary field can only be deleted when it's the last remaining field. For relation fields with an inverse, the inverse field on the linked table is removed too. Existing records keep their other values untouched.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          fieldId: { type: "string" },
        },
        required: ["fieldId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const fieldId = stringArg(args, "fieldId");
        if (!fieldId) throw new Error("fieldId is required");
        // Ownership: field → table → workspace
        const f = await ctx.prisma.baseField.findFirst({
          where: { id: fieldId, deletedAt: null },
          include: { table: { select: { workspaceId: true } } },
        });
        if (!f || f.table.workspaceId !== ctx.connection.workspaceId) {
          throw new Error("Field not found");
        }
        await assertTableWrite(ctx, f.tableId, { kind: "structure" });
        const result = await fieldService.deleteField(ctx.prisma, fieldId);
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "search_base_records",
      description:
        "Full-text search across one custom table's records using a case-insensitive substring match on the serialized values JSON. Returns up to `limit` records (default 50, hard max 200) ordered by recency. Useful when you don't know the exact field to match on. For structured filters across specific fields, use `query_base_records` instead. Cross-table workspace search isn't supported — pass a tableId.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string" },
          query: { type: "string", description: "Case-insensitive substring (min 2 chars)" },
          limit: { type: "number" },
        },
        required: ["tableId", "query"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const tableId = stringArg(args, "tableId");
        const query = stringArg(args, "query");
        if (!tableId || !query) throw new Error("tableId and query are required");
        if (query.length < 2) throw new Error("query must be at least 2 chars");
        const t = await ctx.prisma.baseTable.findFirst({
          where: { id: tableId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!t) throw new Error("Table not found");
        const limitArg = typeof args["limit"] === "number" ? Math.min(Math.max(1, args["limit"] as number), 200) : 50;
        // Match against the JSONB-stringified values. This catches text, number,
        // dates (ISO-formatted), and option IDs. It does not understand cached
        // option labels — for label search, query a select field directly.
        const escaped = query.replace(/[%_]/g, (c) => "\\" + c);
        const records = await ctx.prisma.$queryRawUnsafe<Array<{ id: string; tableId: string; values: unknown; createdAt: Date; updatedAt: Date }>>(
          `SELECT id, "tableId", values, "createdAt", "updatedAt"
           FROM "BaseRecord"
           WHERE "tableId" = $1
             AND "deletedAt" IS NULL
             AND values::text ILIKE $2
           ORDER BY "updatedAt" DESC
           LIMIT $3`,
          tableId,
          `%${escaped}%`,
          limitArg,
        );
        return {
          items: records.map((r) => ({
            id: r.id,
            tableId: r.tableId,
            values: r.values,
            createdAt: r.createdAt.toISOString(),
            updatedAt: r.updatedAt.toISOString(),
          })),
          total: records.length,
          query,
          limit: limitArg,
        };
      },
    },

    // ─── VIEWS ────────────────────────────────────────────────

    {
      name: "list_base_views",
      description:
        "List the views defined on a custom table (or a system source: tasks|projects|routine_runs). Returns each view's id, name, type, privacy, and full config (filter, sort, visibleFieldIds, typeConfig).",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {
          sourceKind: { type: "string", enum: ["custom", "system"], description: "Default 'custom'" },
          sourceId: { type: "string", description: "tableId for custom; 'tasks'|'projects'|'routine_runs' for system" },
        },
        required: ["sourceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const sourceKind = (stringArg(args, "sourceKind") ?? "custom") as "custom" | "system";
        const sourceId = stringArg(args, "sourceId");
        if (!sourceId) throw new Error("sourceId is required");
        if (sourceKind === "custom") {
          const t = await ctx.prisma.baseTable.findFirst({
            where: { id: sourceId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
            select: { id: true },
          });
          if (!t) throw new Error("Table not found");
        }
        const result = await viewService.listViews(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          { sourceKind, sourceId },
        );
        if ("error" in result) throw new Error(result.message);
        return { items: result.data, total: result.data.length };
      },
    },

    {
      name: "create_base_view",
      description:
        "Create a new view on a custom table. Pick the view `type` (table | kanban | list | calendar | timeline | pivot | form), supply a name, and the `visibleFieldIds` array selecting which fields to show — pass [] (or omit) to show every field, which means the view automatically picks up future columns. `filter` defaults to no filter; `sort` defaults to newest-first by __createdAt. `typeConfig` defaults to {type: <type>} for simple variants — pivots need rowFieldIds, kanbans need groupByFieldId, calendars need dateFieldId. The view is created with `privacy: 'private'` and can be shared via the UI.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          tableId: { type: "string", description: "Required when sourceKind='custom' (default)" },
          sourceKind: { type: "string", enum: ["custom", "system"] },
          sourceId: { type: "string", description: "Required when sourceKind='system'" },
          name: { type: "string" },
          type: {
            type: "string",
            enum: ["table", "kanban", "list", "calendar", "timeline", "pivot", "form"],
            description: "Default 'table'",
          },
          visibleFieldIds: {
            type: "array",
            items: { type: "string" },
            description: "Empty array = show every field (recommended for default views)",
          },
          filter: { type: "object", description: "FilterTree (default { op: 'and', children: [] })" },
          sort: { type: "array", description: "Array of { fieldId, direction: 'asc'|'desc' }" },
          groupBy: { type: "object", description: "{ fieldId } (table view grouping)" },
          typeConfig: { type: "object", description: "Per-type config; defaults to { type: <type> }" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const name = stringArg(args, "name");
        if (!name) throw new Error("name is required");
        const sourceKind = (stringArg(args, "sourceKind") ?? "custom") as "custom" | "system";
        const sourceId = sourceKind === "custom"
          ? stringArg(args, "tableId") ?? stringArg(args, "sourceId")
          : stringArg(args, "sourceId");
        if (!sourceId) throw new Error("tableId (or sourceId for system) is required");
        const type = (stringArg(args, "type") ?? "table") as BaseViewType;

        if (sourceKind === "custom") {
          const t = await ctx.prisma.baseTable.findFirst({
            where: { id: sourceId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
            select: { id: true },
          });
          if (!t) throw new Error("Table not found");
        }

        const visibleFieldIds = Array.isArray(args["visibleFieldIds"])
          ? (args["visibleFieldIds"] as string[]).filter((s) => typeof s === "string")
          : [];
        const filter = (args["filter"] as FilterTree | undefined) ?? { op: "and", children: [] };
        const sort = (args["sort"] as SortSpec | undefined) ?? [
          { fieldId: "__createdAt", direction: "desc" },
        ];
        const groupBy = (args["groupBy"] as { fieldId: string } | null | undefined) ?? null;
        const typeConfig =
          (args["typeConfig"] as ViewTypeConfig | undefined) ?? ({ type } as ViewTypeConfig);

        const config: BaseViewConfig = {
          filter,
          sort,
          groupBy,
          visibleFieldIds,
          typeConfig,
        };

        const result = await viewService.createView(ctx.prisma, {
          workspaceId: ctx.connection.workspaceId,
          source: { kind: sourceKind, id: sourceId } as never,
          name,
          type,
          config,
          createdById: ctx.connection.userId,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "update_base_view",
      description:
        "Patch a saved view's name, config (filter/sort/visibleFieldIds/groupBy/typeConfig), or privacy. Only fields passed are changed; others are preserved. `privacy` can only be changed by the view's creator. Private views are visible only to their creator; workspace views are visible to all members. To replace the filter or sort entirely, pass a complete new value — the JSON config is replaced, not merged.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          viewId: { type: "string" },
          name: { type: "string" },
          config: { type: "object", description: "Full BaseViewConfig — replaces the existing config wholesale" },
          privacy: { type: "string", enum: ["private", "workspace"], description: "Creator-only; visibility scope" },
        },
        required: ["viewId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const viewId = stringArg(args, "viewId");
        if (!viewId) throw new Error("viewId is required");
        // Workspace ownership: view → workspace
        const v = await ctx.prisma.baseView.findFirst({
          where: { id: viewId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!v) throw new Error("View not found");
        const patch: {
          name?: string;
          config?: BaseViewConfig;
          privacy?: BaseViewPrivacy;
        } = {};
        if (typeof args["name"] === "string") patch.name = args["name"] as string;
        if (args["config"] !== undefined) patch.config = args["config"] as BaseViewConfig;
        if (typeof args["privacy"] === "string") patch.privacy = args["privacy"] as BaseViewPrivacy;
        const result = await viewService.updateView(
          ctx.prisma,
          viewId,
          ctx.connection.userId,
          patch,
        );
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    // ─── MANY-TO-MANY LINKS ───────────────────────────────────

    {
      name: "manage_record_links",
      description:
        "Create, list, or delete many-to-many links between records, or cross-entity links to projects/tasks/sections. Action: 'create' (requires fieldId + targetRecordId OR entityType+entityId for cross-entity), 'list' (returns outgoing+incoming links, optionally filtered by fieldId), 'delete' (requires linkId). For cross-entity links, pass entityType ('project'|'task'|'section') and entityId instead of targetRecordId.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "list", "delete"] },
          recordId: { type: "string", description: "The source record" },
          fieldId: { type: "string", description: "The many_to_many relation field (for create/list)" },
          targetRecordId: { type: "string", description: "The target record to link to (for create, record-to-record)" },
          entityType: { type: "string", enum: ["project", "task", "section"], description: "Cross-entity target type (for create cross-entity link)" },
          entityId: { type: "string", description: "Cross-entity target id (for create cross-entity link)" },
          linkId: { type: "string", description: "The link id to remove (for delete)" },
          metadata: { type: "object", description: "Optional metadata to store on the link (for create)" },
        },
        required: ["action", "recordId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const action = stringArg(args, "action");
        const recordId = stringArg(args, "recordId");
        if (!recordId) throw new Error("recordId is required");
        // The tool's static scope is base.read (the list action is a read),
        // but create and delete are writes — a read-only connection must not
        // write. Split the scope check inside the handler (no other
        // multi-action tool in the codebase does this yet).
        if ((action === "create" || action === "delete") && !ctx.connection.scopes.includes("base.write")) {
          throw new InsufficientScopeError("base.write");
        }
        // Link create/delete are record writes — guests are refused (reads/list stay).
        if (action === "create" || action === "delete") {
          await assertNotWorkspaceGuest(ctx);
        }

        const record = await ctx.prisma.baseRecord.findFirst({
          where: { id: recordId, deletedAt: null },
          include: { table: { select: { workspaceId: true } } },
        });
        if (!record || record.table.workspaceId !== ctx.connection.workspaceId) {
          throw new Error("Record not found");
        }

        if (action === "create" || action === "delete") {
          await assertTableWrite(ctx, record.tableId, { kind: "contribute" });
        }

        if (action === "create") {
          const fieldId = stringArg(args, "fieldId");
          const entityType = stringArg(args, "entityType");
          const entityId = stringArg(args, "entityId");

          // Cross-entity link
          if (entityType && entityId) {
            if (!fieldId) throw new Error("fieldId required for cross-entity create");
            // The target entity must live in this workspace — otherwise the
            // link would let `list` read a foreign entity's name.
            await assertCrossEntityTargetInWorkspace(ctx, entityType, entityId);
            const metadata = (args["metadata"] as Record<string, unknown>) ?? undefined;
            const result = await crossEntityService.createCrossEntityLink(ctx.prisma, ctx.connection.userId, {
              recordId,
              fieldId,
              entityType,
              entityId,
              metadata,
            });
            if ("error" in result) throw new Error(result.message);
            return result.data;
          }

          // Standard record-to-record link
          const targetRecordId = stringArg(args, "targetRecordId");
          if (!fieldId || !targetRecordId) throw new Error("fieldId and targetRecordId required for create");
          // The target must be a live record of this workspace too — otherwise a
          // foreign id could be linked (and its values read back via `list`).
          await assertBaseRecordInWorkspace(ctx, targetRecordId);
          // The relation field must belong to the SOURCE record's table — a
          // foreign field id would hang the link off another table's column.
          const linkField = await ctx.prisma.baseField.findFirst({
            where: { id: fieldId, tableId: record.tableId, deletedAt: null },
            select: { id: true },
          });
          if (!linkField) throw new Error("Field not found");
          const metadata = (args["metadata"] as Record<string, unknown>) ?? undefined;
          const existing = await ctx.prisma.baseRecordLink.findFirst({
            where: { sourceRecordId: recordId, targetRecordId, fieldId },
          });
          if (existing) throw new Error("Link already exists");
          const link = await ctx.prisma.baseRecordLink.create({
            data: {
              sourceRecordId: recordId,
              targetRecordId,
              fieldId,
              ...(metadata ? { metadata: JSON.parse(JSON.stringify(metadata)) } : {}),
            },
          });
          return link;
        }

        if (action === "list") {
          const fieldId = stringArg(args, "fieldId");

          // If fieldId is provided, also return cross-entity links
          const fieldFilter = fieldId ? { fieldId } : {};
          const [outgoing, incoming] = await Promise.all([
            ctx.prisma.baseRecordLink.findMany({
              where: { sourceRecordId: recordId, ...fieldFilter },
              include: { targetRecord: { select: { id: true, values: true, tableId: true } } },
            }),
            ctx.prisma.baseRecordLink.findMany({
              where: { targetRecordId: recordId, ...fieldFilter },
              include: { sourceRecord: { select: { id: true, values: true, tableId: true } } },
            }),
          ]);

          // Also fetch cross-entity links if a fieldId is given
          let crossEntityLinks: unknown[] = [];
          if (fieldId) {
            const ceResult = await crossEntityService.listLinksByRecord(ctx.prisma, ctx.connection.userId, recordId, fieldId);
            if (!("error" in ceResult)) {
              crossEntityLinks = ceResult.data;
            }
          }

          const open = await openTableIds(ctx.prisma, ctx.connection.userId, [
            ...outgoing.map((link) => link.targetRecord.tableId),
            ...incoming.map((link) => link.sourceRecord.tableId),
          ]);
          return {
            outgoing: outgoing.filter((link) => open.has(link.targetRecord.tableId)),
            incoming: incoming.filter((link) => open.has(link.sourceRecord.tableId)),
            crossEntityLinks,
          };
        }

        if (action === "delete") {
          const linkId = stringArg(args, "linkId");
          if (!linkId) throw new Error("linkId required for delete");

          // Try standard record link first
          const link = await ctx.prisma.baseRecordLink.findUnique({ where: { id: linkId } });
          if (link) {
            if (link.sourceRecordId !== recordId && link.targetRecordId !== recordId) {
              throw new Error("Link not found");
            }
            await ctx.prisma.baseRecordLink.delete({ where: { id: linkId } });
            return { ok: true };
          }

          // Try cross-entity link: it must belong to a record of THIS
          // workspace — the service deletes by id alone.
          const ceLink = await ctx.prisma.crossEntityLink.findUnique({ where: { id: linkId } });
          if (ceLink) {
            await assertBaseRecordInWorkspace(ctx, ceLink.recordId);
            const ceResult = await crossEntityService.deleteCrossEntityLink(ctx.prisma, linkId);
            if ("error" in ceResult) throw new Error(ceResult.message);
            return ceResult.data;
          }
          throw new Error("Link not found");
        }

        throw new Error("action must be create, list, or delete");
      },
    },
  ];
}
