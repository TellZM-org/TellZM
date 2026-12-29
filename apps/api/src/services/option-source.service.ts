import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../lib/service-result.js";
import type { WorkspaceResolver } from "../lib/workspace-guard.js";
import { getProjectAccess, projectWhere } from "./project-access/index.js";
import { getVisiblePeople, seesPerson, withoutAddress } from "./visible-people.service.js";

type OptionItem = {
  value: string;
  label: string;
  labelAr?: string;
  active: boolean;
  extra?: Record<string, unknown>;
};

/**
 * :sourceId → OptionSource (direct workspaceId; deletedAt) — the workspace-guard
 * resolver for option-sources.route.ts. Lives here because workspace-guard.ts
 * does not carry a resolver for this model (spec 078 brief).
 */
export const resolveOptionSource: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.optionSource.findUnique({
    where: { id },
    select: { workspaceId: true, createdById: true, deletedAt: true },
  });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId, ownerId: row.createdById } : null;
};

// ─── List ────────────────────────────────────────────────────

export async function listOptionSources(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ServiceResult<unknown[]>> {
  const sources = await prisma.optionSource.findMany({
    where: { workspaceId, deletedAt: null },
    orderBy: { updatedAt: "desc" },
    include: { table: { select: { id: true, name: true } } },
  });

  return {
    data: sources.map((s: any) => ({
      id: s.id,
      workspaceId: s.workspaceId,
      name: s.name,
      nameAr: s.nameAr,
      description: s.description,
      type: s.type,
      tableId: s.tableId,
      tableName: s.table?.name ?? null,
      displayColumn: s.displayColumn,
      valueColumn: s.valueColumn,
      extraColumns: s.extraColumns,
      entityType: s.entityType,
      options: s.options,
      optionCount: s.type === "static" ? (s.options as OptionItem[] ?? []).length : 0,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    })),
  };
}

// ─── Get ─────────────────────────────────────────────────────

export async function getOptionSource(
  prisma: PrismaClient,
  sourceId: string,
): Promise<ServiceResult<unknown>> {
  const s = await prisma.optionSource.findUnique({
    where: { id: sourceId },
    include: { table: { select: { id: true, name: true } } },
  }) as any;
  if (!s || s.deletedAt) return { error: "NOT_FOUND", message: "Option source not found" };

  return {
    data: {
      id: s.id,
      workspaceId: s.workspaceId,
      name: s.name,
      nameAr: s.nameAr,
      description: s.description,
      type: s.type,
      tableId: s.tableId,
      tableName: s.table?.name ?? null,
      displayColumn: s.displayColumn,
      valueColumn: s.valueColumn,
      extraColumns: s.extraColumns,
      entityType: s.entityType,
      options: s.options,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    },
  };
}

// ─── Create ──────────────────────────────────────────────────

/**
 * A tableId (and its display/value columns) arrives in the request BODY, where
 * the route-level workspaceGuard cannot see it (spec 078 §2): the service must
 * tenancy-check it. The table must be a LIVE table of THIS workspace and the
 * columns live fields OF THAT table — otherwise the same NOT_FOUND a missing
 * id gets (the message carries nothing read from the foreign row).
 */
async function requireOwnedTableAndColumns(
  prisma: PrismaClient,
  workspaceId: string,
  tableId: string,
  displayColumn?: string,
  valueColumn?: string,
): Promise<ServiceResult<null>> {
  const table = await prisma.baseTable.findFirst({
    where: { id: tableId, workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!table) return { error: "NOT_FOUND", message: "Table not found" };
  for (const columnId of [displayColumn, valueColumn]) {
    if (!columnId) continue;
    const field = await prisma.baseField.findFirst({
      where: { id: columnId, tableId, deletedAt: null },
      select: { id: true },
    });
    if (!field) return { error: "NOT_FOUND", message: "Field not found" };
  }
  return { data: null };
}

export async function createOptionSource(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  input: {
    name: string;
    nameAr?: string;
    description?: string;
    type: string;
    tableId?: string;
    displayColumn?: string;
    valueColumn?: string;
    extraColumns?: { fieldId: string; alias: string }[];
    entityType?: string;
    options?: OptionItem[];
  },
): Promise<ServiceResult<{ id: string }>> {
  if (input.tableId) {
    const owned = await requireOwnedTableAndColumns(
      prisma, workspaceId, input.tableId, input.displayColumn, input.valueColumn,
    );
    if ("error" in owned) return owned;
  }
  const source = await prisma.optionSource.create({
    data: {
      workspaceId,
      name: input.name,
      nameAr: input.nameAr,
      description: input.description,
      type: input.type,
      tableId: input.tableId,
      displayColumn: input.displayColumn,
      valueColumn: input.valueColumn,
      extraColumns: input.extraColumns as Prisma.InputJsonValue ?? undefined,
      entityType: input.entityType,
      options: input.options as unknown as Prisma.InputJsonValue ?? undefined,
      createdById: userId,
    },
  });
  return { data: { id: source.id } };
}

// ─── Update ──────────────────────────────────────────────────

export async function updateOptionSource(
  prisma: PrismaClient,
  sourceId: string,
  input: Record<string, unknown>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const source = await prisma.optionSource.findUnique({ where: { id: sourceId } });
  if (!source || source.deletedAt) return { error: "NOT_FOUND", message: "Option source not found" };

  const data: Record<string, unknown> = {};
  const keys = ["name", "nameAr", "description", "type", "tableId", "displayColumn", "valueColumn", "extraColumns", "entityType", "options"];
  for (const k of keys) {
    if (input[k] !== undefined) data[k] = input[k];
  }

  // The update touches the table binding (tableId and/or its columns): the
  // EFFECTIVE table — the one the source will point at after this update —
  // must be a live table of the source's own workspace (spec 078 R2).
  const touchesTableBinding =
    input["tableId"] !== undefined || input["displayColumn"] !== undefined || input["valueColumn"] !== undefined;
  if (touchesTableBinding) {
    const effectiveTableId = (input["tableId"] as string | undefined) ?? source.tableId;
    if (effectiveTableId) {
      const owned = await requireOwnedTableAndColumns(
        prisma, source.workspaceId, effectiveTableId,
        (input["displayColumn"] as string | undefined) ?? source.displayColumn ?? undefined,
        (input["valueColumn"] as string | undefined) ?? source.valueColumn ?? undefined,
      );
      if ("error" in owned) return owned;
    }
  }

  await prisma.optionSource.update({ where: { id: sourceId }, data });
  return { data: { updated: true } };
}

// ─── Delete ──────────────────────────────────────────────────

export async function deleteOptionSource(
  prisma: PrismaClient,
  sourceId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const source = await prisma.optionSource.findUnique({ where: { id: sourceId } });
  if (!source || source.deletedAt) return { error: "NOT_FOUND", message: "Option source not found" };
  await prisma.optionSource.update({ where: { id: sourceId }, data: { deletedAt: new Date() } });
  return { data: { deleted: true } };
}

// ─── Lists that a form names ────────────────────────────────

/** The ids of all lists that these fields take their choices from, also in the columns of a table. */
export function namedSources(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(namedSources);
  if (!value || typeof value !== "object") return [];
  const { optionSourceId, ...rest } = value as Record<string, unknown>;
  return [...(typeof optionSourceId === "string" && optionSourceId ? [optionSourceId] : []), ...Object.values(rest).flatMap(namedSources)];
}

/** Refuses fields that name a list of another workspace. What the form names already may stay: it gives no choices. */
export async function refuseForeignSources(
  prisma: PrismaClient,
  workspaceId: string,
  fields: unknown,
  before: unknown = [],
): Promise<{ error: "VALIDATION"; message: string } | null> {
  const known = new Set(namedSources(before));
  const ids = [...new Set(namedSources(fields))].filter((id) => !known.has(id));
  if (ids.length === 0) return null;
  const own = await prisma.optionSource.count({ where: { id: { in: ids }, workspaceId } });
  return own === ids.length ? null : { error: "VALIDATION", message: "Option source not found" };
}

// ─── Resolve Options (the critical function) ─────────────────
// Returns the actual options a dropdown should show, resolved from
// the source type (static list, base table query, or entity list).
// Projects and sections are those the person who fills in the form can
// open. `viewerId` is null in a public form: nobody is signed in, and
// the lists of the workspace are empty (spec 086, spec 088).

export async function resolveOptions(
  prisma: PrismaClient,
  sourceId: string,
  workspaceId: string,
  viewerId: string | null,
  filters?: Record<string, unknown>, // For cascade: { filterColumn: filterValue }
): Promise<ServiceResult<OptionItem[]>> {
  const source = await prisma.optionSource.findUnique({
    where: { id: sourceId },
    include: { table: { include: { fields: { where: { deletedAt: null }, orderBy: { position: "asc" } } } } },
  }) as any;
  // A form can name a list of another workspace since earlier; it gives nothing away.
  if (!source || source.deletedAt || source.workspaceId !== workspaceId) return { error: "NOT_FOUND", message: "Option source not found" };

  switch (source.type) {
    case "static": {
      let items = (source.options ?? []) as OptionItem[];
      // Apply cascade filters on extra columns
      if (filters) {
        items = items.filter(item => {
          for (const [col, val] of Object.entries(filters)) {
            const itemVal = item.extra?.[col];
            if (itemVal === undefined) continue;
            if (Array.isArray(val)) { if (!val.includes(itemVal)) return false; }
            else if (itemVal !== val) return false;
          }
          return true;
        });
      }
      return { data: items.filter(i => i.active) };
    }

    case "base_table": {
      if (!source.tableId || !source.table) return { data: [] };
      // Re-check at READ time (spec 078 R2): a source stored before the
      // create/update tenancy check may point at another workspace's table —
      // it resolves to an empty dropdown rather than leaking that table's rows.
      if (source.table.workspaceId !== source.workspaceId) return { data: [] };
      const displayField = source.table.fields.find((f: any) => f.id === source.displayColumn);
      const valueField = source.table.fields.find((f: any) => f.id === source.valueColumn);
      if (!displayField || !valueField) return { data: [] };

      const extraCols = (source.extraColumns ?? []) as { fieldId: string; alias: string }[];

      const records = await prisma.baseRecord.findMany({
        where: { tableId: source.tableId, deletedAt: null },
        orderBy: { createdAt: "asc" },
        take: 1000,
      });

      let items: OptionItem[] = records.map((r: any) => {
        const vals = r.values as Record<string, unknown>;
        const extra: Record<string, unknown> = {};
        for (const ec of extraCols) {
          extra[ec.alias] = vals[ec.fieldId];
        }
        return {
          value: String(vals[valueField.id] ?? r.id),
          label: String(vals[displayField.id] ?? ""),
          active: true,
          extra,
        };
      });

      // Apply cascade filters
      if (filters) {
        items = items.filter(item => {
          for (const [col, val] of Object.entries(filters)) {
            const itemVal = item.extra?.[col];
            if (itemVal === undefined) continue;
            if (Array.isArray(val)) { if (!val.includes(itemVal)) return false; }
            else if (itemVal !== val) return false;
          }
          return true;
        });
      }

      return { data: items };
    }

    case "entity_list": {
      const items = await resolveEntityList(prisma, workspaceId, viewerId, source.entityType as string);
      return { data: items };
    }

    default:
      return { data: [] };
  }
}

async function resolveEntityList(
  prisma: PrismaClient,
  workspaceId: string,
  viewerId: string | null,
  entityType: string,
): Promise<OptionItem[]> {
  switch (entityType) {
    case "members": {
      if (viewerId === null) return [];
      const members = await prisma.workspaceMember.findMany({
        where: { workspaceId, isActive: true },
        include: { user: { select: { id: true, name: true, email: true } } },
      });
      const visible = await getVisiblePeople(prisma, viewerId, workspaceId);
      return members
        .filter((m) => seesPerson(visible, m.userId))
        .map((m) => withoutAddress(visible, m.user))
        .map((user) => ({ value: user.id, label: user.name ?? user.email, active: true }));
    }
    case "projects": {
      if (viewerId === null) return [];
      const projects = await prisma.project.findMany({
        where: projectWhere(await getProjectAccess(prisma, viewerId, workspaceId)),
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });
      return projects.map((p) => ({ value: p.id, label: p.name, active: true }));
    }
    case "tags": {
      if (viewerId === null) return [];
      const tags = await prisma.tag.findMany({
        where: { workspaceId },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });
      return tags.map((t: any) => ({ value: t.id, label: t.name, active: true }));
    }
    case "sections": {
      if (viewerId === null) return [];
      const sections = await prisma.section.findMany({
        where: { project: projectWhere(await getProjectAccess(prisma, viewerId, workspaceId)), deletedAt: null },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
        take: 500,
      });
      return sections.map((s) => ({ value: s.id, label: s.name, active: true }));
    }
    default:
      return [];
  }
}
