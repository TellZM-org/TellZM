import type { PrismaClient, MemberRole } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { WorkspaceResolver } from "../../lib/workspace-guard.js";
import { namesOfOpen } from "../linked-entity.service.js";
import { spaceRecordWriteRefusal } from "../space/space-permissions.service.js";
import { openTableIds, tableOpens } from "./table-access.js";

type CrossEntityLinkRow = {
  id: string;
  recordId: string;
  fieldId: string;
  entityType: string;
  entityId: string;
  metadata: unknown;
  createdAt: Date;
};

/** The other end of a relation the viewer cannot open: the relation stays, without id, name and notes (spec 086). */
type ClosedLinkRow = Omit<CrossEntityLinkRow, "entityId" | "metadata"> & { entityId: null; metadata: null };

type RecordLink =
  | { link: CrossEntityLinkRow; entity: { id: string; name: string; type: string } }
  | { link: ClosedLinkRow; entity: { closed: true } };

// ─── 1. createCrossEntityLink ────────────────────────────────────

export async function createCrossEntityLink(
  prisma: PrismaClient,
  userId: string,
  input: {
    recordId: string;
    fieldId: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, unknown>;
  },
): Promise<ServiceResult<CrossEntityLinkRow>> {
  const refusal = await recordLinkRefusal(prisma, userId, input.recordId);
  if (refusal) return refusal;
  const record = await prisma.baseRecord.findUniqueOrThrow({
    where: { id: input.recordId },
    select: { tableId: true, table: { select: { workspaceId: true } } },
  });

  // The other end must be open to the person, in the workspace of the record.
  const target = { type: input.entityType, id: input.entityId };
  const nameOf = await namesOfOpen(prisma, userId, record.table.workspaceId, [target]);
  if (nameOf(target) === null) return NOT_FOUND_ERR;

  // The field is a relation of the record's own table.
  const field = await prisma.baseField.findFirst({
    where: { id: input.fieldId, tableId: record.tableId, deletedAt: null },
  });
  if (!field) return { error: "NOT_FOUND", message: "Field not found" };
  if (field.type !== "relation")
    return { error: "VALIDATION", message: "Field must be a relation type" };

  // Check for duplicate
  const existing = await prisma.crossEntityLink.findFirst({
    where: {
      recordId: input.recordId,
      fieldId: input.fieldId,
      entityType: input.entityType,
      entityId: input.entityId,
    },
  });
  if (existing) return { error: "DUPLICATE", message: "Link already exists" };

  const link = await prisma.crossEntityLink.create({
    data: {
      recordId: input.recordId,
      fieldId: input.fieldId,
      entityType: input.entityType,
      entityId: input.entityId,
      ...(input.metadata ? { metadata: input.metadata as object } : {}),
    },
  });

  return { data: link };
}

// ─── 2. listLinksByRecord ────────────────────────────────────────

export async function listLinksByRecord(
  prisma: PrismaClient,
  viewerId: string,
  recordId: string,
  fieldId: string,
): Promise<ServiceResult<RecordLink[]>> {
  const workspaceId = await recordWorkspaceId(prisma, recordId);
  if (workspaceId === null || !(await recordOpens(prisma, viewerId, recordId))) return { error: "NOT_FOUND", message: "Record not found" };
  const links = await prisma.crossEntityLink.findMany({
    where: { recordId, fieldId },
  });
  const nameOf = await namesOfOpen(prisma, viewerId, workspaceId, links.map((link) => ({ type: link.entityType, id: link.entityId })));
  return {
    data: links.map((link): RecordLink => {
      const name = nameOf({ type: link.entityType, id: link.entityId });
      if (name === null) return { link: { ...link, entityId: null, metadata: null }, entity: { closed: true } };
      return { link, entity: { id: link.entityId, name, type: link.entityType } };
    }),
  };
}

// ─── 3. listLinksByEntity ────────────────────────────────────────

export async function listLinksByEntity(
  prisma: PrismaClient,
  viewerId: string,
  entityType: string,
  entityId: string,
  workspaceId: string,
): Promise<
  ServiceResult<
    Array<{
      link: CrossEntityLinkRow;
      record: { id: string; displayName: string; tableName: string; tableId: string; fieldId: string };
    }>
  >
> {
  const entity = { type: entityType, id: entityId };
  const nameOf = await namesOfOpen(prisma, viewerId, workspaceId, [entity]);
  if (nameOf(entity) === null) return NOT_FOUND_ERR;
  const links = await prisma.crossEntityLink.findMany({
    where: { entityType, entityId },
    include: {
      record: {
        select: { id: true, values: true, tableId: true },
      },
      field: {
        select: { id: true, tableId: true },
      },
    },
  });

  // Filter to links whose records belong to tables in the given workspace
  const results: Array<{
    link: CrossEntityLinkRow;
    record: { id: string; displayName: string; tableName: string; tableId: string; fieldId: string };
  }> = [];

  const open = await openTableIds(prisma, viewerId, links.map((link) => link.record.tableId));
  for (const linkWithRel of links) {
    if (!open.has(linkWithRel.record.tableId)) continue;
    const table = await prisma.baseTable.findFirst({
      where: { id: linkWithRel.record.tableId, workspaceId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!table) continue;

    // Get primary field value for display name
    const primaryField = await prisma.baseField.findFirst({
      where: { tableId: table.id, isPrimary: true, deletedAt: null },
      select: { id: true },
    });

    const values = (linkWithRel.record.values ?? {}) as Record<string, unknown>;
    const displayName = primaryField
      ? String(values[primaryField.id] ?? "Untitled")
      : "Untitled";

    results.push({
      link: {
        id: linkWithRel.id,
        recordId: linkWithRel.recordId,
        fieldId: linkWithRel.fieldId,
        entityType: linkWithRel.entityType,
        entityId: linkWithRel.entityId,
        metadata: linkWithRel.metadata,
        createdAt: linkWithRel.createdAt,
      },
      record: {
        id: linkWithRel.record.id,
        displayName,
        tableName: table.name,
        tableId: table.id,
        fieldId: linkWithRel.fieldId,
      },
    });
  }

  return { data: results };
}

// ─── 4. deleteCrossEntityLink ────────────────────────────────────

export async function deleteCrossEntityLink(
  prisma: PrismaClient,
  userId: string,
  linkId: string,
): Promise<ServiceResult<{ ok: true }>> {
  const link = await prisma.crossEntityLink.findUnique({ where: { id: linkId } });
  if (!link) return { error: "NOT_FOUND", message: "Link not found" };
  const refusal = await recordLinkRefusal(prisma, userId, link.recordId);
  if (refusal) return refusal;

  await prisma.crossEntityLink.delete({ where: { id: linkId } });
  return { data: { ok: true } };
}

// ─── 5. Access control (spec 078, contracts/access-control.md) ───────────────
//
// A CrossEntityLink joins two ends: the record side (a BaseRecord through a
// relation BaseField) and the entity side (a project, task or section). Every
// id arrives in the request BODY or QUERY, never the URL, so the router-level
// workspaceGuard cannot see them — the functions below are asked instead: for a
// change by the service functions themselves, for the list by the route
// (all ids are resolved to their owning workspace and each must have the caller
// as an ACTIVE member: isActive = true, workspace not deleted, user not deleted
// — the same R5 rule workspace-guard's fetchMembership applies). A failure is
// the standard NOT_FOUND so a probe learns nothing; a member whose role is
// GUEST lacks the family's write right (§2a: write = member other than guest)
// and gets FORBIDDEN instead.
//
// Whether the entity side is open to the person is asked in the service
// functions above, because the assistant tools call them too.

export type LinkAccessError = { error: "NOT_FOUND" | "FORBIDDEN"; message: string };

const NOT_FOUND_ERR: LinkAccessError = { error: "NOT_FOUND", message: "Not found" };

/**
 * The membership row with the caller's role, under the same active-membership
 * rule as lib/workspace-guard (isActive true, workspace and user not deleted).
 * Returns null when the caller is not a fully active member; mirrors
 * fetchMembership because that helper is not exported and reads cannot carry a
 * role to the guest check.
 */
async function activeMembershipWithRole(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ role: MemberRole } | null> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: {
      role: true,
      isActive: true,
      workspace: { select: { deletedAt: true } },
      user: { select: { deletedAt: true } },
    },
  });
  if (!member || !member.isActive) return null;
  if (member.workspace.deletedAt !== null || member.user.deletedAt !== null) return null;
  return { role: member.role };
}

/** recordId → its BaseRecord's table's workspace (null on missing/soft-deleted). */
async function recordWorkspaceId(prisma: PrismaClient, recordId: string): Promise<string | null> {
  const record = await prisma.baseRecord.findUnique({
    where: { id: recordId },
    select: { deletedAt: true, table: { select: { workspaceId: true, deletedAt: true } } },
  });
  if (!record || record.deletedAt !== null || record.table.deletedAt !== null) return null;
  return record.table.workspaceId;
}

/** Whether the table of a record is open to this person (table-access.ts). */
async function recordOpens(prisma: PrismaClient, userId: string, recordId: string): Promise<boolean> {
  const record = await prisma.baseRecord.findUnique({ where: { id: recordId }, select: { tableId: true } });
  return record !== null && tableOpens(prisma, userId, record.tableId);
}

/** fieldId → its BaseField's table's workspace (null on missing/soft-deleted). */
async function fieldWorkspaceId(prisma: PrismaClient, fieldId: string): Promise<string | null> {
  const field = await prisma.baseField.findUnique({
    where: { id: fieldId },
    select: { deletedAt: true, table: { select: { workspaceId: true, deletedAt: true } } },
  });
  if (!field || field.deletedAt !== null || field.table.deletedAt !== null) return null;
  return field.table.workspaceId;
}

/**
 * Null, or why the person may not add or remove a link of this record. For every way in (route and assistant tools): an
 * active member of the workspace to whom the table is open, no guest, and in a space with a role that may contribute.
 */
export async function recordLinkRefusal(prisma: PrismaClient, userId: string, recordId: string): Promise<LinkAccessError | null> {
  const workspaceId = await recordWorkspaceId(prisma, recordId);
  const member = workspaceId && (await activeMembershipWithRole(prisma, workspaceId, userId));
  if (!member || !(await recordOpens(prisma, userId, recordId))) return NOT_FOUND_ERR;
  if (member.role === "GUEST") return { error: "FORBIDDEN", message: "Guests cannot modify cross-entity links" };
  const refusal = await spaceRecordWriteRefusal(prisma, recordId, userId, "contribute");
  return refusal === null ? null : { error: "FORBIDDEN", message: refusal };
}

/**
 * GET /cross-entity-links?recordId&fieldId — read = active member (a guest may
 * read): both halves of the record side must be in member workspaces.
 */
export async function assertListLinksByRecordAccess(
  prisma: PrismaClient,
  userId: string,
  recordId: string,
  fieldId: string,
): Promise<LinkAccessError | null> {
  const [recordWs, fieldWs] = await Promise.all([
    recordWorkspaceId(prisma, recordId),
    fieldWorkspaceId(prisma, fieldId),
  ]);
  if (!recordWs || !fieldWs) return NOT_FOUND_ERR;
  const [recordMember, fieldMember] = await Promise.all([
    activeMembershipWithRole(prisma, recordWs, userId),
    activeMembershipWithRole(prisma, fieldWs, userId),
  ]);
  if (!recordMember || !fieldMember) return NOT_FOUND_ERR;
  return null;
}

/**
 * :linkId → CrossEntityLink → record → table → workspace. One query. Null on a
 * missing link or a soft-deleted record/table. The plugin-level workspaceGuard
 * uses this for DELETE /cross-entity-links/:linkId (the link lives on its
 * record side's workspace); the resolver is defined here, not in
 * lib/workspace-guard.ts, because that file must not be edited for new models.
 */
export const resolveCrossEntityLink: WorkspaceResolver = async (prisma, id) => {
  const link = await prisma.crossEntityLink.findUnique({
    where: { id },
    select: {
      record: {
        select: {
          deletedAt: true,
          table: { select: { workspaceId: true, deletedAt: true } },
        },
      },
    },
  });
  if (!link || link.record.deletedAt !== null || link.record.table.deletedAt !== null) return null;
  return { workspaceId: link.record.table.workspaceId };
};
