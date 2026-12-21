import type { Prisma, PrismaClient } from "@prisma/client";
import { GTD_SYSTEM_FIELDS } from "@axon/shared-types";
import type { GtdTableDTO } from "@axon/shared-types";

function findGtdTables(db: Prisma.TransactionClient, workspaceId: string) {
  return db.baseTable.findMany({
    where: { workspaceId, isSystemGtd: true, deletedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * Two first requests at once once made two tables for some people, and either of
 * them was shown. The records of the later ones move into the first; they keep
 * their ids, so links, comments and history stay with them.
 */
async function mergeLaterTables(tx: Prisma.TransactionClient, workspaceId: string) {
  const [first, ...later] = await findGtdTables(tx, workspaceId);
  if (!first) return null;
  for (const table of later) {
    const own = await tx.baseField.findMany({ where: { tableId: first.id, isSystem: true, deletedAt: null } });
    const fields = await tx.baseField.findMany({ where: { tableId: table.id } });
    const renamed = new Map<string, string>();
    for (const field of fields) {
      const same = field.isSystem ? own.find((f) => f.name === field.name) : undefined;
      if (same) {
        renamed.set(field.id, same.id);
        await tx.baseRecordLink.updateMany({ where: { fieldId: field.id }, data: { fieldId: same.id } });
        await tx.crossEntityLink.updateMany({ where: { fieldId: field.id }, data: { fieldId: same.id } });
      } else {
        // A field the person added: it comes along.
        await tx.baseField.update({ where: { id: field.id }, data: { tableId: first.id, isPrimary: false } });
      }
    }
    for (const record of await tx.baseRecord.findMany({ where: { tableId: table.id } })) {
      const values = Object.entries((record.values ?? {}) as Prisma.JsonObject).map(([id, value]) => [renamed.get(id) ?? id, value]);
      await tx.baseRecord.update({
        where: { id: record.id },
        data: { tableId: first.id, values: Object.fromEntries(values) as Prisma.InputJsonValue, updatedAt: record.updatedAt },
      });
    }
    await tx.baseTable.update({ where: { id: table.id }, data: { deletedAt: new Date() } });
  }
  return first;
}

export async function ensureGtdTable(prisma: PrismaClient, userId: string, workspaceId: string) {
  const tables = await findGtdTables(prisma, workspaceId);
  if (tables.length === 1) return tables[0]!;

  // Create GTD table with system fields and default views in a transaction
  return prisma.$transaction(async (tx) => {
    // Two requests at once would make two tables: nothing in the database forbids the second.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`gtd-table:${workspaceId}`}))`;
    const made = await mergeLaterTables(tx, workspaceId);
    if (made) return made;

    const table = await tx.baseTable.create({
      data: {
        workspaceId,
        name: "Get Things Done",
        description: "Personal task management",
        isSystemGtd: true,
        createdById: userId,
      },
    });

    // Create system fields
    let primaryFieldId: string | null = null;
    for (const fieldDef of GTD_SYSTEM_FIELDS) {
      const def = fieldDef as { name: string; type: string; sortOrder: number; isPrimary?: boolean; config?: object };
      const field = await tx.baseField.create({
        data: {
          tableId: table.id,
          name: def.name,
          type: def.type,
          isPrimary: def.isPrimary ?? false,
          isSystem: true,
          position: def.sortOrder,
          config: (def.config ?? {}) as any,
        },
      });
      if (def.isPrimary) primaryFieldId = field.id;
    }

    // Set primary field on table
    if (primaryFieldId) {
      await tx.baseTable.update({
        where: { id: table.id },
        data: { primaryFieldId },
      });
    }

    // Create 3 default views
    // 1. Grid view - "All Items"
    await tx.baseView.create({
      data: {
        workspaceId,
        sourceKind: "custom",
        sourceId: table.id,
        name: "All Items",
        type: "table",
        privacy: "private",
        config: {
          filter: { op: "and", children: [] },
          sort: [{ fieldId: "__createdAt", direction: "desc" }],
          groupBy: null,
          visibleFieldIds: [],
          typeConfig: { type: "table" },
        } as unknown as object,
        createdById: userId,
      },
    });

    // 2. Kanban view - "Board" grouped by Status
    const statusField = await tx.baseField.findFirst({
      where: { tableId: table.id, name: "Status", deletedAt: null },
    });
    await tx.baseView.create({
      data: {
        workspaceId,
        sourceKind: "custom",
        sourceId: table.id,
        name: "Board",
        type: "kanban",
        privacy: "private",
        config: {
          filter: { op: "and", children: [] },
          sort: [],
          groupBy: statusField ? { fieldId: statusField.id } : null,
          visibleFieldIds: [],
          typeConfig: statusField
            ? { type: "kanban", groupByFieldId: statusField.id }
            : { type: "kanban", groupByFieldId: "" },
        } as unknown as object,
        createdById: userId,
      },
    });

    // 3. Grid view - "Priority List" sorted by Priority then Due Date
    const priorityField = await tx.baseField.findFirst({
      where: { tableId: table.id, name: "Priority", deletedAt: null },
    });
    const dueDateField = await tx.baseField.findFirst({
      where: { tableId: table.id, name: "Due Date", deletedAt: null },
    });
    const prioritySorts: Array<{ fieldId: string; direction: string }> = [];
    if (priorityField) prioritySorts.push({ fieldId: priorityField.id, direction: "asc" });
    if (dueDateField) prioritySorts.push({ fieldId: dueDateField.id, direction: "asc" });

    await tx.baseView.create({
      data: {
        workspaceId,
        sourceKind: "custom",
        sourceId: table.id,
        name: "Priority List",
        type: "table",
        privacy: "private",
        config: {
          filter: { op: "and", children: [] },
          sort: prioritySorts,
          groupBy: null,
          visibleFieldIds: [],
          typeConfig: { type: "table" },
        } as unknown as object,
        createdById: userId,
      },
    });

    return table;
  });
}

export async function getGtdTable(prisma: PrismaClient, userId: string, workspaceId: string): Promise<GtdTableDTO> {
  const table = await ensureGtdTable(prisma, userId, workspaceId);

  const [fieldCount, viewCount, recordCount] = await Promise.all([
    prisma.baseField.count({ where: { tableId: table.id, deletedAt: null } }),
    prisma.baseView.count({ where: { sourceKind: "custom", sourceId: table.id, deletedAt: null } }),
    prisma.baseRecord.count({ where: { tableId: table.id, deletedAt: null } }),
  ]);

  return {
    tableId: table.id,
    name: table.name,
    workspaceId: table.workspaceId,
    fieldCount,
    viewCount,
    recordCount,
  };
}
