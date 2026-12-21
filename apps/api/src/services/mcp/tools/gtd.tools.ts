import type { ToolDefinition } from "./types.js";
import { stringArg, boolArg } from "./types.js";
import { ensureGtdTable } from "../../gtd.service.js";

export function getGtdTools(): ToolDefinition[] {
  return [
    {
      name: "list_gtd_items",
      description:
        "List personal Get Things Done items. Returns all GTD records from the user's personal workspace with optional status/priority filters.",
      requiredScope: "gtd.read",
      inputSchema: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["todo", "in_progress", "done", "waiting", "someday"],
            description: "Filter by status",
          },
          priority: {
            type: "string",
            enum: ["urgent", "high", "medium", "low", "none"],
            description: "Filter by priority",
          },
          search: { type: "string", description: "Search by title (case-insensitive substring match)" },
          limit: { type: "number", description: "Max items to return (default 50, max 200)" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        // Connection boundary (M2): the tool acts on the personal workspace
        // ONLY when the connection is bound to it — the caller's personal
        // workspace for another binding must not be reachable here. Membership
        // must be active and the workspace live.
        const personalWs = await ctx.prisma.workspace.findFirst({
          where: {
            id: ctx.connection.workspaceId,
            isPersonal: true,
            deletedAt: null,
            members: { some: { userId: ctx.connection.userId, isActive: true } },
          },
        });
        if (!personalWs) return { items: [], total: 0 };

        const table = await ensureGtdTable(ctx.prisma, ctx.connection.userId, personalWs.id);
        const fields = await ctx.prisma.baseField.findMany({
          where: { tableId: table.id, deletedAt: null },
          orderBy: { position: "asc" },
        });
        const fieldByName = new Map(fields.map((f) => [f.name, f.id]));

        const records = await ctx.prisma.baseRecord.findMany({
          where: { tableId: table.id, deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: Math.min(Number(args["limit"]) || 50, 200),
        });

        const statusFilter = stringArg(args, "status");
        const priorityFilter = stringArg(args, "priority");
        const searchFilter = stringArg(args, "search")?.toLowerCase();

        const items = records
          .map((r) => {
            const vals = r.values as Record<string, unknown>;
            return {
              id: r.id,
              title: fieldByName.get("Title") ? String(vals[fieldByName.get("Title")!] ?? "") : "",
              status: fieldByName.get("Status") ? String(vals[fieldByName.get("Status")!] ?? "todo") : "todo",
              priority: fieldByName.get("Priority") ? String(vals[fieldByName.get("Priority")!] ?? "none") : "none",
              dueDate: fieldByName.get("Due Date") ? (vals[fieldByName.get("Due Date")!] as string | null) : null,
              startDate: fieldByName.get("Start Date") ? (vals[fieldByName.get("Start Date")!] as string | null) : null,
              description: fieldByName.get("Description") ? String(vals[fieldByName.get("Description")!] ?? "") : "",
              checklist: fieldByName.get("Checklist") ? (vals[fieldByName.get("Checklist")!] as Array<{ text: string; checked: boolean }> ?? []) : [],
              notes: fieldByName.get("Notes") ? String(vals[fieldByName.get("Notes")!] ?? "") : "",
              createdAt: r.createdAt.toISOString(),
            };
          })
          .filter((item) => {
            if (statusFilter && item.status !== statusFilter) return false;
            if (priorityFilter && item.priority !== priorityFilter) return false;
            if (searchFilter && !item.title.toLowerCase().includes(searchFilter)) return false;
            return true;
          });

        return { items, total: items.length };
      },
    },

    {
      name: "get_gtd_item",
      description: "Get a single GTD item by ID with all field values.",
      requiredScope: "gtd.read",
      inputSchema: {
        type: "object",
        properties: {
          itemId: { type: "string", description: "The GTD record ID" },
        },
        required: ["itemId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const itemId = stringArg(args, "itemId");
        if (!itemId) throw new Error("itemId is required");

        // Workspace-scoped: a foreign id must be indistinguishable from a
        // missing one ("GTD item not found"), never an access-denied oracle.
        const record = await ctx.prisma.baseRecord.findFirst({
          where: { id: itemId, deletedAt: null, table: { isSystemGtd: true, workspaceId: ctx.connection.workspaceId } },
          include: { table: true },
        });
        if (!record) throw new Error("GTD item not found");
        if (!record.table.isSystemGtd) throw new Error("Not a GTD record");

        const member = await ctx.prisma.workspaceMember.findFirst({
          where: {
            workspaceId: record.table.workspaceId,
            userId: ctx.connection.userId,
            isActive: true,
            workspace: { deletedAt: null },
          },
        });
        if (!member) throw new Error("Access denied");

        const fields = await ctx.prisma.baseField.findMany({
          where: { tableId: record.tableId, deletedAt: null },
          orderBy: { position: "asc" },
        });

        const vals = record.values as Record<string, unknown>;
        const result: Record<string, unknown> = { id: record.id, createdAt: record.createdAt.toISOString() };
        for (const field of fields) {
          result[field.name] = vals[field.id] ?? null;
        }
        return result;
      },
    },

    {
      name: "create_gtd_item",
      description:
        "Create a new personal GTD item. At minimum provide a title. Status defaults to 'todo' if not specified.",
      requiredScope: "gtd.write",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Title of the GTD item (required)" },
          description: { type: "string", description: "Detailed description" },
          status: {
            type: "string",
            enum: ["todo", "in_progress", "done", "waiting", "someday"],
            description: "Status (default: todo)",
          },
          priority: {
            type: "string",
            enum: ["urgent", "high", "medium", "low", "none"],
            description: "Priority (default: none)",
          },
          dueDate: { type: "string", description: "Due date in ISO 8601 format" },
          startDate: { type: "string", description: "Start date in ISO 8601 format" },
          notes: { type: "string", description: "Additional notes" },
          checklist: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: { type: "string" },
                checked: { type: "boolean" },
              },
              required: ["text"],
            },
            description: "Checklist items",
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const title = stringArg(args, "title");
        if (!title) throw new Error("title is required");

        // Connection boundary (M2) — see list_gtd_items.
        const personalWs = await ctx.prisma.workspace.findFirst({
          where: {
            id: ctx.connection.workspaceId,
            isPersonal: true,
            deletedAt: null,
            members: { some: { userId: ctx.connection.userId, isActive: true } },
          },
        });
        if (!personalWs) throw new Error("No personal workspace found");

        const table = await ensureGtdTable(ctx.prisma, ctx.connection.userId, personalWs.id);
        const fields = await ctx.prisma.baseField.findMany({
          where: { tableId: table.id, deletedAt: null },
        });
        const fieldByName = new Map(fields.map((f) => [f.name, f.id]));

        const values: Record<string, unknown> = {};
        if (fieldByName.has("Title")) values[fieldByName.get("Title")!] = title;
        if (fieldByName.has("Description") && args["description"]) values[fieldByName.get("Description")!] = args["description"];
        if (fieldByName.has("Status")) values[fieldByName.get("Status")!] = stringArg(args, "status") ?? "todo";
        if (fieldByName.has("Priority")) values[fieldByName.get("Priority")!] = stringArg(args, "priority") ?? "none";
        if (fieldByName.has("Due Date") && args["dueDate"]) values[fieldByName.get("Due Date")!] = args["dueDate"];
        if (fieldByName.has("Start Date") && args["startDate"]) values[fieldByName.get("Start Date")!] = args["startDate"];
        if (fieldByName.has("Notes") && args["notes"]) values[fieldByName.get("Notes")!] = args["notes"];
        if (fieldByName.has("Checklist") && args["checklist"]) {
          const items = (args["checklist"] as Array<{ text: string; checked?: boolean }>).map((c) => ({
            text: c.text,
            checked: c.checked ?? false,
          }));
          values[fieldByName.get("Checklist")!] = items;
        }

        const record = await ctx.prisma.baseRecord.create({
          data: {
            tableId: table.id,
            createdById: ctx.connection.userId,
            values: values as any,
          },
        });

        return { id: record.id, title, status: values[fieldByName.get("Status")!] ?? "todo", createdAt: record.createdAt.toISOString() };
      },
    },

    {
      name: "update_gtd_item",
      description:
        "Update an existing GTD item. Only provide fields you want to change.",
      requiredScope: "gtd.write",
      inputSchema: {
        type: "object",
        properties: {
          itemId: { type: "string", description: "The GTD record ID to update" },
          title: { type: "string", description: "New title" },
          description: { type: "string", description: "New description" },
          status: {
            type: "string",
            enum: ["todo", "in_progress", "done", "waiting", "someday"],
            description: "New status",
          },
          priority: {
            type: "string",
            enum: ["urgent", "high", "medium", "low", "none"],
            description: "New priority",
          },
          dueDate: { type: "string", description: "New due date (ISO 8601), or empty string to clear" },
          startDate: { type: "string", description: "New start date (ISO 8601), or empty string to clear" },
          notes: { type: "string", description: "New notes" },
          checklist: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: { type: "string" },
                checked: { type: "boolean" },
              },
              required: ["text"],
            },
            description: "Replace entire checklist",
          },
        },
        required: ["itemId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const itemId = stringArg(args, "itemId");
        if (!itemId) throw new Error("itemId is required");

        // Workspace-scoped: a foreign id must be indistinguishable from a
        // missing one ("GTD item not found"), never an access-denied oracle.
        const record = await ctx.prisma.baseRecord.findFirst({
          where: { id: itemId, deletedAt: null, table: { isSystemGtd: true, workspaceId: ctx.connection.workspaceId } },
          include: { table: true },
        });
        if (!record) throw new Error("GTD item not found");
        if (!record.table.isSystemGtd) throw new Error("Not a GTD record");

        const member = await ctx.prisma.workspaceMember.findFirst({
          where: {
            workspaceId: record.table.workspaceId,
            userId: ctx.connection.userId,
            isActive: true,
            workspace: { deletedAt: null },
          },
        });
        if (!member) throw new Error("Access denied");

        const fields = await ctx.prisma.baseField.findMany({
          where: { tableId: record.tableId, deletedAt: null },
        });
        const fieldByName = new Map(fields.map((f) => [f.name, f.id]));

        const values = { ...(record.values as Record<string, unknown>) };

        const fieldUpdates: [string, string][] = [
          ["Title", "title"], ["Description", "description"], ["Status", "status"],
          ["Priority", "priority"], ["Due Date", "dueDate"], ["Start Date", "startDate"], ["Notes", "notes"],
        ];

        for (const [fieldName, argName] of fieldUpdates) {
          if (args[argName] !== undefined && fieldByName.has(fieldName)) {
            const val = args[argName];
            values[fieldByName.get(fieldName)!] = val === "" ? null : val;
          }
        }

        if (args["checklist"] !== undefined && fieldByName.has("Checklist")) {
          const items = (args["checklist"] as Array<{ text: string; checked?: boolean }>).map((c) => ({
            text: c.text,
            checked: c.checked ?? false,
          }));
          values[fieldByName.get("Checklist")!] = items;
        }

        await ctx.prisma.baseRecord.update({
          where: { id: itemId },
          data: { values: values as any },
        });

        return { id: itemId, updated: true };
      },
    },

    {
      name: "delete_gtd_item",
      description: "Soft-delete a GTD item (can be recovered within 90 days).",
      requiredScope: "gtd.write",
      inputSchema: {
        type: "object",
        properties: {
          itemId: { type: "string", description: "The GTD record ID to delete" },
        },
        required: ["itemId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const itemId = stringArg(args, "itemId");
        if (!itemId) throw new Error("itemId is required");

        // Workspace-scoped: a foreign id must be indistinguishable from a
        // missing one ("GTD item not found"), never an access-denied oracle.
        const record = await ctx.prisma.baseRecord.findFirst({
          where: { id: itemId, deletedAt: null, table: { isSystemGtd: true, workspaceId: ctx.connection.workspaceId } },
          include: { table: true },
        });
        if (!record) throw new Error("GTD item not found");
        if (!record.table.isSystemGtd) throw new Error("Not a GTD record");

        const member = await ctx.prisma.workspaceMember.findFirst({
          where: {
            workspaceId: record.table.workspaceId,
            userId: ctx.connection.userId,
            isActive: true,
            workspace: { deletedAt: null },
          },
        });
        if (!member) throw new Error("Access denied");

        await ctx.prisma.baseRecord.update({
          where: { id: itemId },
          data: { deletedAt: new Date() },
        });

        return { id: itemId, deleted: true };
      },
    },

    {
      name: "toggle_gtd_checklist",
      description:
        "Toggle a checklist item on a GTD item. Provide the item index (0-based) to toggle its checked state.",
      requiredScope: "gtd.write",
      inputSchema: {
        type: "object",
        properties: {
          itemId: { type: "string", description: "The GTD record ID" },
          checklistIndex: { type: "number", description: "Index of the checklist item to toggle (0-based)" },
        },
        required: ["itemId", "checklistIndex"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const itemId = stringArg(args, "itemId");
        if (!itemId) throw new Error("itemId is required");
        const index = args["checklistIndex"] as number;
        if (typeof index !== "number" || index < 0) throw new Error("checklistIndex must be a non-negative number");

        // Workspace-scoped: a foreign id must be indistinguishable from a
        // missing one ("GTD item not found"), never an access-denied oracle.
        const record = await ctx.prisma.baseRecord.findFirst({
          where: { id: itemId, deletedAt: null, table: { isSystemGtd: true, workspaceId: ctx.connection.workspaceId } },
          include: { table: true },
        });
        if (!record) throw new Error("GTD item not found");
        if (!record.table.isSystemGtd) throw new Error("Not a GTD record");

        const member = await ctx.prisma.workspaceMember.findFirst({
          where: {
            workspaceId: record.table.workspaceId,
            userId: ctx.connection.userId,
            isActive: true,
            workspace: { deletedAt: null },
          },
        });
        if (!member) throw new Error("Access denied");

        const fields = await ctx.prisma.baseField.findMany({
          where: { tableId: record.tableId, name: "Checklist", deletedAt: null },
        });
        const checklistFieldId = fields[0]?.id;
        if (!checklistFieldId) throw new Error("Checklist field not found");

        const values = { ...(record.values as Record<string, unknown>) };
        const checklist = (values[checklistFieldId] as Array<{ text: string; checked: boolean }>) ?? [];

        if (index >= checklist.length) throw new Error(`Checklist has only ${checklist.length} items, index ${index} is out of range`);

        checklist[index]!.checked = !checklist[index]!.checked;
        values[checklistFieldId] = checklist;

        await ctx.prisma.baseRecord.update({
          where: { id: itemId },
          data: { values: values as any },
        });

        return {
          id: itemId,
          checklistItem: checklist[index],
          totalItems: checklist.length,
          completedItems: checklist.filter((c) => c.checked).length,
        };
      },
    },
  ];
}
