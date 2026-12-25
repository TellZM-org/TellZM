import type { PrismaClient } from "@prisma/client";
import type { BaseTable, BaseField, FieldTypeConfig } from "@axon/shared-types";
import { fieldFromDb } from "./field-types.js";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { assertCanAssignTo, AssignmentNotAuthorizedError } from "../asset-assignment.service.js";
import { requireCompanyRole } from "../../lib/company-access.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import { tableWhere } from "./table-access.js";

function tableFromDb(row: {
  id: string;
  workspaceId: string;
  name: string;
  icon: string | null;
  description: string | null;
  primaryFieldId: string | null;
  assignedToCompanyId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  fields?: Array<Parameters<typeof fieldFromDb>[0]>;
}): BaseTable {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    icon: row.icon,
    description: row.description,
    primaryFieldId: row.primaryFieldId,
    assignedToCompanyId: row.assignedToCompanyId,
    fields: (row.fields ?? [])
      .filter((f) => !f.deletedAt)
      .map(fieldFromDb)
      .sort((a, b) => a.position - b.position),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

export async function listTables(
  prisma: PrismaClient,
  viewerId: string,
  workspaceId: string,
  opts: { includeDeleted?: boolean } = {},
): Promise<ServiceResult<Array<BaseTable & { recordCount: number }>>> {
  const rows = await prisma.baseTable.findMany({
    where: {
      AND: [await tableWhere(prisma, viewerId, workspaceId)],
      ...(opts.includeDeleted ? {} : { deletedAt: null }),
      NOT: [
        { name: { startsWith: "__system_" } },
        { space: { isNot: null } },
      ],
    },
    include: { fields: true, _count: { select: { records: { where: { deletedAt: null } } } } },
    orderBy: { updatedAt: "desc" },
  });
  return {
    data: rows.map((r) => ({
      ...tableFromDb(r),
      recordCount: r._count.records,
    })),
  };
}

export async function getTable(
  prisma: PrismaClient,
  tableId: string,
): Promise<ServiceResult<BaseTable>> {
  const row = await prisma.baseTable.findFirst({
    where: { id: tableId, deletedAt: null },
    include: { fields: true },
  });
  if (!row) return { error: "NOT_FOUND", message: "Table not found" };
  return { data: tableFromDb(row) };
}

export async function createTable(
  prisma: PrismaClient,
  input: { workspaceId: string; name: string; icon?: string | null; description?: string | null; createdById: string },
): Promise<DetailedResult<BaseTable>> {
  const name = input.name.trim();
  if (!name || name.length > 80)
    return { error: "VALIDATION", message: "name must be 1-80 chars" };

  const gate = await assertCanCreate(prisma, { workspaceId: input.workspaceId }, "table", {
    actorUserId: input.createdById,
  });
  if (!gate.ok) return gate.error;

  const existing = await prisma.baseTable.findFirst({
    where: {
      workspaceId: input.workspaceId,
      deletedAt: null,
      name: { equals: name, mode: "insensitive" },
    },
    select: { id: true },
  });
  if (existing) return { error: "NAME_CONFLICT", message: "A table with this name already exists" };

  const result = await prisma.$transaction(async (tx) => {
    const table = await tx.baseTable.create({
      data: {
        workspaceId: input.workspaceId,
        name,
        icon: input.icon ?? null,
        description: input.description ?? null,
        createdById: input.createdById,
      },
    });
    const primaryConfig: FieldTypeConfig = { type: "text" };
    const primaryField = await tx.baseField.create({
      data: {
        tableId: table.id,
        name: "Name",
        type: "text",
        config: primaryConfig as unknown as object,
        position: 0,
        isPrimary: true,
      },
    });
    const updated = await tx.baseTable.update({
      where: { id: table.id },
      data: { primaryFieldId: primaryField.id },
    });
    // Default "All records" view. visibleFieldIds=[] is interpreted as
    // "show every field" by the renderer, so new columns added later are
    // surfaced automatically without anyone having to touch the view config.
    await tx.baseView.create({
      data: {
        workspaceId: input.workspaceId,
        sourceKind: "custom",
        sourceId: table.id,
        name: "All records",
        type: "table",
        privacy: "workspace",
        createdById: input.createdById,
        config: {
          filter: { op: "and", children: [] },
          sort: [{ fieldId: "__createdAt", direction: "desc" }],
          groupBy: null,
          visibleFieldIds: [],
          typeConfig: { type: "table" },
        } as unknown as object,
      },
    });
    const full = await tx.baseTable.findUniqueOrThrow({
      where: { id: updated.id },
      include: { fields: true },
    });
    return full;
  });

  return { data: tableFromDb(result) };
}

export async function updateTable(
  prisma: PrismaClient,
  tableId: string,
  patch: { name?: string; icon?: string | null; description?: string | null; primaryFieldId?: string; assignedToCompanyId?: string | null },
  actorUserId?: string,
): Promise<ServiceResult<BaseTable>> {
  const existing = await prisma.baseTable.findFirst({
    where: { id: tableId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Table not found" };

  if ("assignedToCompanyId" in patch && patch.assignedToCompanyId !== undefined) {
    try {
      await assertCanAssignTo(prisma, existing.workspaceId, patch.assignedToCompanyId);
    } catch (err) {
      if (err instanceof AssignmentNotAuthorizedError) {
        return { error: "FORBIDDEN", message: err.message };
      }
      throw err;
    }
    // The actor-side rule from spec §6.1 (clarification 2026-06-06 Q3), which
    // asset-assignment.service deliberately leaves to the entity services:
    // assigning a table to a company is accepted only from an admin or owner
    // of THAT company. `assignedToCompanyId` names a destination in the request
    // body, so the workspace guard never sees it — this is the separate,
    // destination-side membership check (access-control.md §2 item 5).
    // Callers that have already scoped the actor (assistant tools, workers)
    // omit `actorUserId` and keep the pre-existing target-side check only.
    if (patch.assignedToCompanyId !== null && actorUserId !== undefined) {
      const companyRole = await requireCompanyRole(
        prisma,
        patch.assignedToCompanyId,
        actorUserId,
        ["ADMIN", "OWNER"],
      );
      if ("error" in companyRole) {
        return { error: "FORBIDDEN", message: "Only an admin of the target company can assign this table to it" };
      }
    }
  }

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name || name.length > 80)
      return { error: "VALIDATION", message: "name must be 1-80 chars" };
    const conflict = await prisma.baseTable.findFirst({
      where: {
        workspaceId: existing.workspaceId,
        deletedAt: null,
        id: { not: tableId },
        name: { equals: name, mode: "insensitive" },
      },
    });
    if (conflict) return { error: "NAME_CONFLICT", message: "A table with this name already exists" };
  }
  if (patch.primaryFieldId !== undefined) {
    const pf = await prisma.baseField.findFirst({
      where: { id: patch.primaryFieldId, tableId, deletedAt: null },
    });
    if (!pf) return { error: "VALIDATION", message: "primaryFieldId must reference a live field on this table" };
  }

  const updated = await prisma.baseTable.update({
    where: { id: tableId },
    data: {
      name: patch.name,
      icon: patch.icon,
      description: patch.description,
      primaryFieldId: patch.primaryFieldId,
      ...("assignedToCompanyId" in patch && patch.assignedToCompanyId !== undefined && {
        assignedToCompanyId: patch.assignedToCompanyId,
      }),
    },
    include: { fields: true },
  });
  return { data: tableFromDb(updated) };
}

export async function deleteTable(
  prisma: PrismaClient,
  tableId: string,
): Promise<ServiceResult<{ tableId: string; workspaceId: string }>> {
  const existing = await prisma.baseTable.findFirst({
    where: { id: tableId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Table not found" };
  if (existing.isSystemGtd) return { error: "FORBIDDEN", message: "System tables cannot be deleted" };

  const now = new Date();
  await prisma.$transaction([
    prisma.baseTable.update({ where: { id: tableId }, data: { deletedAt: now } }),
    prisma.baseField.updateMany({
      where: { tableId, deletedAt: null },
      data: { deletedAt: now },
    }),
    prisma.baseRecord.updateMany({
      where: { tableId, deletedAt: null },
      data: { deletedAt: now },
    }),
    prisma.baseView.updateMany({
      where: { sourceKind: "custom", sourceId: tableId, deletedAt: null },
      data: { deletedAt: now },
    }),
    // Feature 069 (T028) — reconciliation hook: any DataTableApi exposing
    // this table becomes inoperative the moment the table is soft-deleted
    // (FR-016). Auto-disable rather than leaving them silently 404ing with
    // no visible status change in the manager UI. `resolveEndpoint`'s
    // table-exists check is the actual read-path guarantee; this hook keeps
    // the stored status in sync with it.
    prisma.dataTableApi.updateMany({
      where: { tableId, status: "active" },
      data: { status: "disabled", disabledReason: "table_deleted" },
    }),
  ]);
  return { data: { tableId, workspaceId: existing.workspaceId } };
}

export async function restoreTable(
  prisma: PrismaClient,
  tableId: string,
): Promise<ServiceResult<BaseTable>> {
  const row = await prisma.baseTable.findUnique({ where: { id: tableId } });
  if (!row || !row.deletedAt) return { error: "NOT_FOUND", message: "Table not found" };
  const cutoff = new Date(Date.now() - 30 * 86400_000);
  if (row.deletedAt < cutoff) return { error: "EXPIRED", message: "Recovery window expired" };

  await prisma.$transaction([
    prisma.baseTable.update({ where: { id: tableId }, data: { deletedAt: null } }),
    prisma.baseField.updateMany({
      where: { tableId, deletedAt: { not: null } },
      data: { deletedAt: null },
    }),
    prisma.baseRecord.updateMany({
      where: { tableId, deletedAt: { not: null } },
      data: { deletedAt: null },
    }),
    prisma.baseView.updateMany({
      where: { sourceKind: "custom", sourceId: tableId, deletedAt: { not: null } },
      data: { deletedAt: null },
    }),
  ]);
  const full = await prisma.baseTable.findUniqueOrThrow({
    where: { id: tableId },
    include: { fields: true },
  });
  return { data: tableFromDb(full) };
}
