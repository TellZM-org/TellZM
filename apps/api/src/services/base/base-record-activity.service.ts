// 058 US 12 — writer hooks + reader for BaseRecordActivity.
import type { Prisma, PrismaClient } from "@prisma/client";
import type { RecordActivityEntry } from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { tableOpens } from "./table-access.js";

const MAX_DIFF_ENTRIES = 50;

type Verb =
  | "record.created"
  | "record.field_updated"
  | "record.deleted"
  | "record.restored"
  | "record.bulk_imported"
  // 062 FR-020b — a public form submission revised an existing entry. Distinct
  // from record.field_updated because the actor is not a member: nobody in the
  // workspace made this change, and a triage decision taken on the original
  // text may no longer hold.
  | "record.public_revised";

export async function logActivity(
  prisma: PrismaClient,
  recordId: string,
  actorId: string | null,
  verb: Verb,
  meta?: Record<string, unknown>,
): Promise<void> {
  await prisma.baseRecordActivity.create({
    data: {
      recordId,
      actorId,
      verb,
      meta: (meta ?? null) as Prisma.InputJsonValue,
    },
  });
}

/** Compute a diff blob (cap at 50 entries) for a record-update call. */
export function buildChangesMeta(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  let count = 0;
  let truncated = false;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
    if (count >= MAX_DIFF_ENTRIES) {
      truncated = true;
      break;
    }
    changes[k] = { from: before[k] ?? null, to: after[k] ?? null };
    count++;
  }
  return { changes, ...(truncated ? { truncated: true } : {}) };
}

export async function listActivity(
  prisma: PrismaClient,
  recordId: string,
  workspaceId: string,
  userId: string,
  opts: { limit?: number; cursor?: string } = {},
): Promise<ServiceResult<{ items: RecordActivityEntry[]; nextCursor: string | null }>> {
  // Verify record + viewer's workspace membership.
  const record = await prisma.baseRecord.findFirst({
    where: { id: recordId, deletedAt: null },
    include: { table: true },
  });
  if (!record) return { error: "NOT_FOUND", message: "Record not found" };
  if (record.table.workspaceId !== workspaceId) {
    return { error: "FORBIDDEN", message: "Wrong workspace" };
  }
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };
  if (!(await tableOpens(prisma, userId, record.tableId))) return { error: "NOT_FOUND", message: "Record not found" };

  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = await prisma.baseRecordActivity.findMany({
    where: { recordId },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > limit;
  const truncatedRows = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? truncatedRows[truncatedRows.length - 1]!.id : null;

  // Resolve actors visible to the viewer.
  const actorIds = [...new Set(truncatedRows.map((r) => r.actorId).filter((id): id is string => !!id))];
  const actors = actorIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, name: true, avatarUrl: true },
      })
    : [];
  const actorMap = new Map(actors.map((a) => [a.id, a]));

  // Look up field names referenced in any diffs.
  const fieldIds = new Set<string>();
  for (const r of truncatedRows) {
    const m = r.meta as { changes?: Record<string, unknown> } | null;
    if (m?.changes) for (const k of Object.keys(m.changes)) fieldIds.add(k);
  }
  const fields = fieldIds.size > 0
    ? await prisma.baseField.findMany({
        where: { id: { in: [...fieldIds] } },
        select: { id: true, name: true, type: true, config: true },
      })
    : [];
  const fieldById = new Map(fields.map((f) => [f.id, f]));

  const userIds = new Set<string>();
  const relationIds = new Set<string>();
  for (const r of truncatedRows) {
    const m = r.meta as { changes?: Record<string, { from: unknown; to: unknown }> } | null;
    if (!m?.changes) continue;
    for (const [fieldId, c] of Object.entries(m.changes)) {
      const field = fieldById.get(fieldId);
      if (field?.type === "user") {
        for (const v of [c?.from, c?.to]) {
          const id = userIdFromValue(v);
          if (id) userIds.add(id);
        }
      }
      if (field?.type === "relation") {
        for (const v of [c?.from, c?.to]) {
          collectIds(v, relationIds);
        }
      }
    }
  }
  const users = userIds.size > 0
    ? await prisma.user.findMany({
        // Only people of this workspace, for the same reason.
        where: { id: { in: [...userIds] }, memberships: { some: { workspaceId } } },
        select: { id: true, name: true },
      })
    : [];
  const userNameById = new Map(users.map((u) => [u.id, u.name ?? u.id]));
  const relationRows = relationIds.size > 0
    ? await prisma.baseRecord.findMany({
        // Only rows of this workspace: an id stored in a value never names a row elsewhere.
        where: { id: { in: [...relationIds] }, deletedAt: null, table: { workspaceId } },
        select: { id: true, values: true, table: { select: { primaryFieldId: true } } },
      })
    : [];
  const relationLabelById = new Map(
    relationRows.map((row) => {
      const vals = (row.values ?? {}) as Record<string, unknown>;
      const pf = row.table.primaryFieldId;
      const label = pf && vals[pf] != null && String(vals[pf]).length > 0 ? String(vals[pf]) : row.id.slice(0, 8);
      return [row.id, label] as const;
    }),
  );

  const visibleRows = truncatedRows.filter((r) => {
    if (r.verb !== "record.field_updated") return true;
    const m = r.meta as { changes?: Record<string, unknown> } | null;
    return !!m?.changes && Object.keys(m.changes).length > 0;
  });

  const items: RecordActivityEntry[] = visibleRows.map((r) => {
    const m = r.meta as { changes?: Record<string, { from: unknown; to: unknown }>; truncated?: boolean; source?: "manual" | "csv_import" | "form_view" } | null;
    const changes = m?.changes
      ? Object.entries(m.changes).map(([fieldId, c]) => {
          const field = fieldById.get(fieldId);
          return {
            fieldId,
            fieldName: field?.name ?? fieldId,
            from: displayActivityValue(field, c?.from ?? null, userNameById, relationLabelById) as never,
            to: displayActivityValue(field, c?.to ?? null, userNameById, relationLabelById) as never,
          };
        })
      : undefined;
    const actor = r.actorId ? actorMap.get(r.actorId) ?? null : null;
    return {
      id: r.id,
      verb: r.verb as RecordActivityEntry["verb"],
      actor,
      ...(changes ? { fieldChanges: changes } : {}),
      ...(m?.truncated ? { truncated: true } : {}),
      ...(m?.source ? { source: m.source } : {}),
      createdAt: r.createdAt.toISOString(),
    };
  });

  return { data: { items, nextCursor } };
}

function userIdFromValue(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object" && "userId" in value && typeof (value as { userId: unknown }).userId === "string") {
    return (value as { userId: string }).userId;
  }
  return null;
}

function collectIds(value: unknown, out: Set<string>): void {
  if (typeof value === "string" && value.length > 0) {
    out.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) {
      if (typeof v === "string" && v.length > 0) out.add(v);
    }
  }
}

function displayActivityValue(
  field: { type: string; config: unknown } | undefined,
  value: unknown,
  userNameById: Map<string, string>,
  relationLabelById: Map<string, string>,
): unknown {
  if (value === null || value === undefined) return value;
  if (field?.type === "user") {
    const id = userIdFromValue(value);
    return id ? (userNameById.get(id) ?? id) : value;
  }
  if (field?.type === "relation") {
    if (typeof value === "string") return relationLabelById.get(value) ?? value;
    if (Array.isArray(value)) {
      return value.map((id) => (typeof id === "string" ? relationLabelById.get(id) ?? id : id));
    }
  }
  return value;
}
