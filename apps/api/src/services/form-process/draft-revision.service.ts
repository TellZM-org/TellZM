/**
 * Process Instance Draft revision history (feature 053, US5).
 *
 * Snapshot the draft state on every save (research D10). A revision row
 * captures the values + per-field meta as they were *before* a patch landed,
 * so consecutive revisions are diff-able without having to replay events.
 *
 * Retention: keep the latest 50 revisions per draft; sweeper job prunes older
 * ones unless they have a non-null `note` (FR-021).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import type {
  DraftFieldUpdatedAt,
  DraftPayload,
  DraftRevisionDiff,
  DraftRevisionSummary,
  DraftValues,
} from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";

type TxOrPrisma = Prisma.TransactionClient | PrismaClient;

const RETENTION_PER_DRAFT = 50;

// ─── snapshot hook (called from patch / discard / submit) ─────────────────

export async function snapshotBeforePatch(
  tx: TxOrPrisma,
  draftId: string,
  actorUserId: string,
  changedFields: Array<{ stageRef: string; fieldKey: string }>,
  note: string | null = null,
): Promise<{ version: number } | null> {
  const draft = await tx.processInstanceDraft.findUnique({
    where: { id: draftId },
    select: { id: true, values: true, fieldUpdatedAt: true },
  });
  if (!draft) return null;

  const latest = await tx.processInstanceDraftRevision.findFirst({
    where: { draftId },
    select: { version: true },
    orderBy: { version: "desc" },
  });
  const nextVersion = (latest?.version ?? 0) + 1;

  await tx.processInstanceDraftRevision.create({
    data: {
      draftId,
      version: nextVersion,
      valuesSnapshot: (draft.values ?? {}) as Prisma.InputJsonValue,
      fieldUpdatedAtSnapshot: (draft.fieldUpdatedAt ?? {}) as Prisma.InputJsonValue,
      takenById: actorUserId,
      changedFieldCount: changedFields.length,
      changedFields: changedFields as unknown as Prisma.InputJsonValue,
      note,
    },
  });

  return { version: nextVersion };
}

// ─── listRevisions ────────────────────────────────────────────────────────

export async function listRevisions(
  prisma: PrismaClient,
  draftId: string,
): Promise<ServiceResult<DraftRevisionSummary[]>> {
  const draft = await prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
    select: { id: true },
  });
  if (!draft) return { error: "NOT_FOUND", message: "Draft not found." };

  const rows = await prisma.processInstanceDraftRevision.findMany({
    where: { draftId },
    orderBy: { version: "desc" },
    include: { takenBy: { select: { id: true, name: true, email: true } } },
  });

  return {
    data: rows.map((r) => ({
      id: r.id,
      version: r.version,
      takenAt: r.takenAt.toISOString(),
      takenBy: { id: r.takenBy.id, name: r.takenBy.name ?? r.takenBy.email },
      note: r.note,
      changedFieldCount: r.changedFieldCount,
      changedFields: (Array.isArray(r.changedFields) ? r.changedFields : []) as Array<{
        stageRef: string;
        fieldKey: string;
      }>,
    })),
  };
}

// ─── getRevisionDiff ──────────────────────────────────────────────────────

export async function getRevisionDiff(
  prisma: PrismaClient,
  draftId: string,
  version: number,
  vs: number | "current" = "current",
): Promise<ServiceResult<DraftRevisionDiff>> {
  const draft = await prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
    select: { id: true, values: true, updatedAt: true },
  });
  if (!draft) return { error: "NOT_FOUND", message: "Draft not found." };

  const left = await prisma.processInstanceDraftRevision.findUnique({
    where: { draftId_version: { draftId, version } },
  });
  if (!left) {
    return { error: "NOT_FOUND", message: `Revision v${version} not found.` };
  }

  let rightValues: DraftValues;
  let rightLabel: number | "current";
  let rightTakenAt: string;
  if (vs === "current") {
    rightValues = (draft.values as unknown as DraftValues) ?? {};
    rightLabel = "current";
    rightTakenAt = draft.updatedAt.toISOString();
  } else {
    const rightRev = await prisma.processInstanceDraftRevision.findUnique({
      where: { draftId_version: { draftId, version: vs } },
    });
    if (!rightRev) {
      return { error: "NOT_FOUND", message: `Revision v${vs} not found.` };
    }
    rightValues = (rightRev.valuesSnapshot as unknown as DraftValues) ?? {};
    rightLabel = vs;
    rightTakenAt = rightRev.takenAt.toISOString();
  }

  const leftValues = (left.valuesSnapshot as unknown as DraftValues) ?? {};
  const fieldDiffs = computeFieldDiffs(leftValues, rightValues);

  return {
    data: {
      left: { version: left.version, takenAt: left.takenAt.toISOString(), values: leftValues },
      right: { version: rightLabel, takenAt: rightTakenAt, values: rightValues },
      fieldDiffs,
    },
  };
}

// ─── restoreRevision ──────────────────────────────────────────────────────

export async function restoreRevision(
  prisma: PrismaClient,
  draftId: string,
  version: number,
  callerUserId: string,
): Promise<ServiceResult<{
  draftId: string;
  restoredFromVersion: number;
  newDraftSavedAt: string;
  payload: DraftPayload;
}>> {
  return prisma.$transaction(async (tx) => {
    const target = await tx.processInstanceDraftRevision.findUnique({
      where: { draftId_version: { draftId, version } },
    });
    if (!target) {
      return { error: "NOT_FOUND", message: `Revision v${version} not found.` } as const;
    }

    // Snapshot the *current* state before overwriting it with the restored one.
    await snapshotBeforePatch(tx, draftId, callerUserId, [], `Auto-snapshot before restoring v${version}`);

    const updated = await tx.processInstanceDraft.update({
      where: { id: draftId },
      data: {
        values: target.valuesSnapshot as Prisma.InputJsonValue,
        fieldUpdatedAt: target.fieldUpdatedAtSnapshot as Prisma.InputJsonValue,
        lastEditedById: callerUserId,
      },
      include: {
        createdBy: { select: { id: true, name: true, email: true } },
        lastEditedBy: { select: { id: true, name: true, email: true } },
      },
    });

    return {
      data: {
        draftId,
        restoredFromVersion: version,
        newDraftSavedAt: updated.updatedAt.toISOString(),
        payload: {
          id: updated.id,
          workspaceId: updated.workspaceId,
          templateId: updated.templateId,
          values: (updated.values as unknown as DraftValues) ?? {},
          fieldUpdatedAt: (updated.fieldUpdatedAt as unknown as DraftFieldUpdatedAt) ?? {},
          createdAt: updated.createdAt.toISOString(),
          createdBy: { id: updated.createdBy.id, name: updated.createdBy.name ?? updated.createdBy.email },
          updatedAt: updated.updatedAt.toISOString(),
          lastEditedBy: {
            id: updated.lastEditedBy.id,
            name: updated.lastEditedBy.name ?? updated.lastEditedBy.email,
          },
        },
      },
    } as const;
  });
}

// ─── setRevisionNote ──────────────────────────────────────────────────────

export async function setRevisionNote(
  prisma: PrismaClient,
  draftId: string,
  version: number,
  note: string | null,
): Promise<ServiceResult<{ version: number; note: string | null }>> {
  const trimmed = note === null ? null : note.trim().slice(0, 500) || null;
  const updated = await prisma.processInstanceDraftRevision.updateMany({
    where: { draftId, version },
    data: { note: trimmed },
  });
  if (updated.count === 0) {
    return { error: "NOT_FOUND", message: `Revision v${version} not found.` };
  }
  return { data: { version, note: trimmed } };
}

// ─── pruneOldestPerDraft (sweeper) ────────────────────────────────────────
//
// Per draft: keep the latest RETENTION_PER_DRAFT versions PLUS any older
// revisions whose `note` is non-null (those are user-protected).

export async function pruneOldestPerDraft(
  prisma: PrismaClient,
  retain: number = RETENTION_PER_DRAFT,
): Promise<{ purged: number }> {
  const drafts = await prisma.processInstanceDraft.findMany({ select: { id: true } });
  let purged = 0;
  for (const d of drafts) {
    const all = await prisma.processInstanceDraftRevision.findMany({
      where: { draftId: d.id },
      orderBy: { version: "desc" },
      select: { id: true, note: true, version: true },
    });
    if (all.length <= retain) continue;
    const purgeable = all.slice(retain).filter((r) => !r.note); // protect notes
    if (purgeable.length === 0) continue;
    const ids = purgeable.map((r) => r.id);
    const result = await prisma.processInstanceDraftRevision.deleteMany({
      where: { id: { in: ids } },
    });
    purged += result.count;
  }
  return { purged };
}

// ─── helpers ──────────────────────────────────────────────────────────────

function computeFieldDiffs(
  left: DraftValues,
  right: DraftValues,
): Array<{ stageRef: string; fieldKey: string; left: unknown; right: unknown }> {
  const diffs: Array<{ stageRef: string; fieldKey: string; left: unknown; right: unknown }> = [];
  const stageRefs = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const sr of stageRefs) {
    const l = left[sr] ?? {};
    const r = right[sr] ?? {};
    const fieldKeys = new Set([...Object.keys(l), ...Object.keys(r)]);
    for (const fk of fieldKeys) {
      const lv = l[fk];
      const rv = r[fk];
      if (!deepEqual(lv, rv)) {
        diffs.push({ stageRef: sr, fieldKey: fk, left: lv ?? null, right: rv ?? null });
      }
    }
  }
  return diffs;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == b;
  if (typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
