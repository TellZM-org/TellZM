import type { PrismaClient, MemberRole } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { WorkspaceResolver } from "../../lib/workspace-guard.js";

type EntityType = "project" | "task" | "section";

type ResolvedEntity = {
  id: string;
  name: string;
  type: EntityType;
};

type CrossEntityLinkRow = {
  id: string;
  recordId: string;
  fieldId: string;
  entityType: string;
  entityId: string;
  metadata: unknown;
  createdAt: Date;
};

// ─── 1. resolveEntityName ────────────────────────────────────────

export async function resolveEntityName(
  prisma: PrismaClient,
  entityType: string,
  entityId: string,
): Promise<ResolvedEntity | null> {
  if (entityType === "project") {
    const row = await prisma.project.findUnique({
      where: { id: entityId },
      select: { id: true, name: true },
    });
    return row ? { id: row.id, name: row.name, type: "project" } : null;
  }
  if (entityType === "task") {
    const row = await prisma.task.findUnique({
      where: { id: entityId },
      select: { id: true, title: true },
    });
    return row ? { id: row.id, name: row.title, type: "task" } : null;
  }
  if (entityType === "section") {
    const row = await prisma.section.findUnique({
      where: { id: entityId },
      select: { id: true, name: true },
    });
    return row ? { id: row.id, name: row.name, type: "section" } : null;
  }
  return null;
}

// ─── 2. createCrossEntityLink ────────────────────────────────────

export async function createCrossEntityLink(
  prisma: PrismaClient,
  input: {
    recordId: string;
    fieldId: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, unknown>;
  },
): Promise<ServiceResult<CrossEntityLinkRow>> {
  // Validate record exists
  const record = await prisma.baseRecord.findFirst({
    where: { id: input.recordId, deletedAt: null },
  });
  if (!record) return { error: "NOT_FOUND", message: "Record not found" };

  // Validate field exists and is a relation
  const field = await prisma.baseField.findFirst({
    where: { id: input.fieldId, deletedAt: null },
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

// ─── 3. listLinksByRecord ────────────────────────────────────────

export async function listLinksByRecord(
  prisma: PrismaClient,
  recordId: string,
  fieldId: string,
): Promise<ServiceResult<Array<{ link: CrossEntityLinkRow; entity: ResolvedEntity | null }>>> {
  const links = await prisma.crossEntityLink.findMany({
    where: { recordId, fieldId },
  });

  const results = await Promise.all(
    links.map(async (link) => {
      const entity = await resolveEntityName(prisma, link.entityType, link.entityId);
      return { link, entity };
    }),
  );

  return { data: results };
}

// ─── 4. listLinksByEntity ────────────────────────────────────────

export async function listLinksByEntity(
  prisma: PrismaClient,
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

  for (const linkWithRel of links) {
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

// ─── 5. deleteCrossEntityLink ────────────────────────────────────

export async function deleteCrossEntityLink(
  prisma: PrismaClient,
  linkId: string,
): Promise<ServiceResult<{ ok: true }>> {
  const link = await prisma.crossEntityLink.findUnique({ where: { id: linkId } });
  if (!link) return { error: "NOT_FOUND", message: "Link not found" };

  await prisma.crossEntityLink.delete({ where: { id: linkId } });
  return { data: { ok: true } };
}

// ─── 6. Access control (spec 078, contracts/access-control.md) ───────────────
//
// A CrossEntityLink joins two ends: the record side (a BaseRecord through a
// relation BaseField) and the entity side (a project, task or section). Every
// id arrives in the request BODY or QUERY, never the URL, so the router-level
// workspaceGuard cannot see them — the route calls the assert* functions below
// (all ids are resolved to their owning workspace and each must have the caller
// as an ACTIVE member: isActive = true, workspace not deleted, user not deleted
// — the same R5 rule workspace-guard's fetchMembership applies). A failure is
// the standard NOT_FOUND so a probe learns nothing; a member whose role is
// GUEST lacks the family's write right (§2a: write = member other than guest)
// and gets FORBIDDEN instead.
//
// The service functions above keep their signatures: they are also called by
// MCP tools whose caller is already workspace-scoped (§2 item on services).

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

/** fieldId → its BaseField's table's workspace (null on missing/soft-deleted). */
async function fieldWorkspaceId(prisma: PrismaClient, fieldId: string): Promise<string | null> {
  const field = await prisma.baseField.findUnique({
    where: { id: fieldId },
    select: { deletedAt: true, table: { select: { workspaceId: true, deletedAt: true } } },
  });
  if (!field || field.deletedAt !== null || field.table.deletedAt !== null) return null;
  return field.table.workspaceId;
}

/** entityType+entityId → the entity's owning workspace (null when absent/unknown kind). */
async function entityWorkspaceId(
  prisma: PrismaClient,
  entityType: string,
  entityId: string,
): Promise<string | null> {
  if (entityType === "project") {
    const row = await prisma.project.findUnique({
      where: { id: entityId },
      select: { workspaceId: true, deletedAt: true },
    });
    return row && row.deletedAt === null ? row.workspaceId : null;
  }
  if (entityType === "task") {
    const row = await prisma.task.findUnique({
      where: { id: entityId },
      select: { workspaceId: true, deletedAt: true },
    });
    return row && row.deletedAt === null ? row.workspaceId : null;
  }
  if (entityType === "section") {
    const row = await prisma.section.findUnique({
      where: { id: entityId },
      select: { deletedAt: true, project: { select: { workspaceId: true } } },
    });
    return row && row.deletedAt === null ? row.project.workspaceId : null;
  }
  return null;
}

/**
 * POST /cross-entity-links — BOTH ends of the link must sit in a workspace the
 * caller is an active member of, and the write right ("member other than
 * guest", §2a) is checked on the record-side workspace that owns the link.
 */
export async function assertCreateLinkAccess(
  prisma: PrismaClient,
  userId: string,
  input: { recordId: string; fieldId: string; entityType: string; entityId: string },
): Promise<LinkAccessError | null> {
  const [recordWs, fieldWs, entityWs] = await Promise.all([
    recordWorkspaceId(prisma, input.recordId),
    fieldWorkspaceId(prisma, input.fieldId),
    entityWorkspaceId(prisma, input.entityType, input.entityId),
  ]);
  if (!recordWs || !fieldWs || !entityWs) return NOT_FOUND_ERR;

  const [recordMember, fieldMember, entityMember] = await Promise.all([
    activeMembershipWithRole(prisma, recordWs, userId),
    activeMembershipWithRole(prisma, fieldWs, userId),
    activeMembershipWithRole(prisma, entityWs, userId),
  ]);
  if (!recordMember || !fieldMember || !entityMember) return NOT_FOUND_ERR;

  if (recordMember.role === "GUEST") {
    return { error: "FORBIDDEN", message: "Guests cannot modify cross-entity links" };
  }
  return null;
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
 * GET /cross-entity-links?entityType&entityId&workspaceId — the entity must
 * live in a member workspace AND the workspace the caller scopes the query to
 * must be a member workspace too (else the result rows leak another
 * workspace's records).
 */
export async function assertListLinksByEntityAccess(
  prisma: PrismaClient,
  userId: string,
  entityType: string,
  entityId: string,
  workspaceId: string,
): Promise<LinkAccessError | null> {
  const entityWs = await entityWorkspaceId(prisma, entityType, entityId);
  if (!entityWs) return NOT_FOUND_ERR;
  const [entityMember, scopeMember] = await Promise.all([
    activeMembershipWithRole(prisma, entityWs, userId),
    activeMembershipWithRole(prisma, workspaceId, userId),
  ]);
  if (!entityMember || !scopeMember) return NOT_FOUND_ERR;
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
