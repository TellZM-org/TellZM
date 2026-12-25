// 063 — transfer ownership of whiteboards, diagrams and their folders.
//
// Ownership already moves in one place: `user-archival.categories.ts` reassigns
// all three tables when an administrator archives someone. This is the same
// field written under different circumstances — by the owner, at any time, for
// one item or one folder tree.
import type { Prisma, PrismaClient } from "@prisma/client";
import type { TransferPreview, TransferResult, TransferRootType } from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { boardPageIsOpen } from "../../lib/whiteboard-permissions.js";
import { collectDescendants, countOf, type Descendants, type FolderTree } from "./folder-tree.js";

export type TransferTarget =
  | { kind: "whiteboard"; id: string }
  | { kind: "whiteboard_folder"; id: string }
  | { kind: "diagram_folder"; id: string };

/** The schema documents subjectType as "USER" | "TEAM" | "WORKSPACE" — and the
 *  permissions service validates against exactly those. Lowercase rows would
 *  be invisible to the resolver while looking correct in the table. */
const SUBJECT_USER = "USER";

const ROOT_TYPE: Record<TransferTarget["kind"], TransferRootType> = {
  whiteboard: "whiteboard",
  whiteboard_folder: "whiteboard_folder",
  diagram_folder: "diagram_folder",
};

type LoadedTarget = {
  id: string;
  kind: TransferTarget["kind"];
  workspaceId: string;
  ownerId: string;
};

/** Load the item under transfer, refusing anything soft-deleted (FR-015). */
async function loadTarget(
  tx: Prisma.TransactionClient,
  target: TransferTarget,
): Promise<LoadedTarget | null> {
  const where = { id: target.id, deletedAt: null };
  const select = { id: true, workspaceId: true, ownerId: true };
  const row =
    target.kind === "whiteboard"
      ? await tx.whiteboard.findFirst({ where, select })
      : target.kind === "whiteboard_folder"
        ? await tx.whiteboardFolder.findFirst({ where, select })
        : await tx.diagramFolder.findFirst({ where, select });
  return row ? { ...row, kind: target.kind } : null;
}

/** A board on a page that this person cannot read is not there for them (spec 086 R15). `collectDescendants` leaves boards on pages out of a folder. */
async function isClosed(prisma: PrismaClient, userId: string, target: TransferTarget): Promise<boolean> {
  if (target.kind !== "whiteboard") return false;
  const board = await prisma.whiteboard.findUnique({ where: { id: target.id }, select: { homePageId: true } });
  return board !== null && !(await boardPageIsOpen(prisma, userId, board.homePageId));
}

/**
 * May `userId` transfer this item?
 *
 * The owner, or a workspace OWNER/ADMIN (FR-001, FR-002). Deliberately NOT
 * `canEditWhiteboard`, which is imported two lines away in neighbouring
 * services and looks like the obvious check — holding EDIT means you may
 * change the content, not give it away (FR-003).
 */
export async function resolveTransferAuthority(
  tx: Prisma.TransactionClient,
  userId: string,
  item: LoadedTarget,
): Promise<boolean> {
  if (item.ownerId === userId) return true;
  const membership = await tx.workspaceMember.findFirst({
    where: {
      workspaceId: item.workspaceId,
      userId,
      role: { in: ["OWNER", "ADMIN"] },
      isActive: true,
      workspace: { deletedAt: null },
    },
    select: { id: true },
  });
  return !!membership;
}

/** Recipient checks (FR-004, FR-013), each naming the rule it broke. */
async function validateRecipient(
  tx: Prisma.TransactionClient,
  item: LoadedTarget,
  recipientId: string,
): Promise<ServiceResult<true>> {
  if (recipientId === item.ownerId) {
    return {
      error: "ALREADY_OWNER",
      message: "That person already owns this — nothing would change",
    };
  }
  const recipient = await tx.user.findFirst({
    where: { id: recipientId },
    select: { id: true, deletedAt: true },
  });
  if (!recipient || recipient.deletedAt) {
    return {
      error: "RECIPIENT_UNAVAILABLE",
      message: "That person's account no longer exists",
    };
  }
  const member = await tx.workspaceMember.findFirst({
    where: { workspaceId: item.workspaceId, userId: recipientId },
    select: { id: true, isActive: true, archivedAt: true },
  });
  if (!member) {
    return {
      error: "RECIPIENT_NOT_IN_WORKSPACE",
      message: "That person is not a member of this workspace, so they could not open it",
    };
  }
  // Archival deactivates the MEMBERSHIP (isActive:false + archivedAt), not the
  // User row — checking the user alone would happily hand content to someone
  // who was archived out of this workspace last week.
  if (!member.isActive || member.archivedAt) {
    return {
      error: "RECIPIENT_UNAVAILABLE",
      message: "That person has been archived from this workspace",
    };
  }
  return { data: true };
}

/**
 * Grant the previous owner explicit EDIT on everything that moved (FR-010).
 *
 * This is a WRITE, not an omission. `getWhiteboardAccess` returns EDIT for
 * `ownerId === userId`, so the previous owner's access is implicit and
 * evaporates the instant ownership changes. Doing nothing here would lock them
 * out of what they just handed over.
 *
 * Upserted, because the source owner may already hold an explicit grant (from
 * a team, say) and the unique constraint would reject a second row. An existing
 * VIEW is raised to EDIT; an existing EDIT is left alone.
 */
async function retainAccess(
  tx: Prisma.TransactionClient,
  sourceOwnerId: string,
  grantedById: string,
  whiteboardIds: string[],
  folders: { tree: FolderTree; ids: string[] },
): Promise<void> {
  for (const whiteboardId of whiteboardIds) {
    await tx.whiteboardPermission.upsert({
      where: {
        whiteboardId_subjectType_subjectId: {
          whiteboardId,
          subjectType: SUBJECT_USER,
          subjectId: sourceOwnerId,
        },
      },
      create: {
        whiteboardId,
        subjectType: SUBJECT_USER,
        subjectId: sourceOwnerId,
        level: "EDIT",
        grantedById,
      },
      update: { level: "EDIT" },
    });
  }
  for (const folderId of folders.ids) {
    const key =
      folders.tree === "whiteboard"
        ? { whiteboardFolderId_subjectType_subjectId: { whiteboardFolderId: folderId, subjectType: SUBJECT_USER, subjectId: sourceOwnerId } }
        : { diagramFolderId_subjectType_subjectId: { diagramFolderId: folderId, subjectType: SUBJECT_USER, subjectId: sourceOwnerId } };
    const create =
      folders.tree === "whiteboard"
        ? {
            // `folderKind` is required and is what the resolver keys on — a row
            // without it is invisible to permission checks while looking fine
            // in the table.
            folderKind: "whiteboard",
            whiteboardFolderId: folderId,
            subjectType: SUBJECT_USER,
            subjectId: sourceOwnerId,
            level: "EDIT",
            grantedById,
          }
        : {
            folderKind: "diagram",
            diagramFolderId: folderId,
            subjectType: SUBJECT_USER,
            subjectId: sourceOwnerId,
            level: "EDIT",
            grantedById,
          };
    await tx.folderPermission.upsert({
      where: key as Prisma.FolderPermissionWhereUniqueInput,
      create: create as Prisma.FolderPermissionUncheckedCreateInput,
      update: { level: "EDIT" },
    });
  }
}

/**
 * Remove the recipient's now-redundant explicit share (FR-012) — they own it,
 * so a share row would show someone shared-with themselves.
 */
async function dropRedundantShares(
  tx: Prisma.TransactionClient,
  recipientId: string,
  whiteboardIds: string[],
  folders: { tree: FolderTree; ids: string[] },
): Promise<void> {
  if (whiteboardIds.length > 0) {
    await tx.whiteboardPermission.deleteMany({
      where: { whiteboardId: { in: whiteboardIds }, subjectType: SUBJECT_USER, subjectId: recipientId },
    });
  }
  if (folders.ids.length > 0) {
    await tx.folderPermission.deleteMany({
      where: {
        ...(folders.tree === "whiteboard"
          ? { whiteboardFolderId: { in: folders.ids } }
          : { diagramFolderId: { in: folders.ids } }),
        subjectType: SUBJECT_USER,
        subjectId: recipientId,
      },
    });
  }
}

export type TransferOutcome = TransferResult & {
  workspaceId: string;
  sourceOwnerId: string;
};

/**
 * Transfer a whiteboard or a folder (with its tree) to `recipientId`.
 *
 * One transaction throughout (FR-007). Ordering matters and is deliberate:
 * retained access is written BEFORE ownership moves, so no window exists in
 * which the previous owner holds neither implicit nor explicit access. Inside
 * a transaction that is invisible to others, but it keeps the code honest if
 * it is ever split.
 */
export async function transferOwnership(
  prisma: PrismaClient,
  performedById: string,
  target: TransferTarget,
  recipientId: string,
): Promise<ServiceResult<TransferOutcome>> {
  if (await isClosed(prisma, performedById, target)) return { error: "NOT_FOUND", message: "Not found" };
  return prisma.$transaction(async (tx) => {
    const item = await loadTarget(tx, target);
    if (!item) return { error: "NOT_FOUND", message: "Not found" };

    const allowed = await resolveTransferAuthority(tx, performedById, item);
    if (!allowed) {
      return {
        error: "FORBIDDEN",
        message: "Only the owner or a workspace administrator can transfer this",
      };
    }

    const recipientCheck = await validateRecipient(tx, item, recipientId);
    if ("error" in recipientCheck) return recipientCheck as ServiceResult<TransferOutcome>;

    // The source owner is read from the ITEM, never from the performer. With an
    // administrator performing the transfer these differ, and the admin owns
    // none of the content — filtering the cascade by the performer would move
    // nothing while reporting success.
    const sourceOwnerId = item.ownerId;

    const tree: FolderTree = item.kind === "diagram_folder" ? "diagram" : "whiteboard";
    let descendants: Descendants = {
      owned: { folderIds: [], whiteboardIds: [] },
      others: { folderIds: [], whiteboardIds: [] },
    };
    if (item.kind !== "whiteboard") {
      descendants = await collectDescendants(tx, tree, item.id, sourceOwnerId);
    }

    const whiteboardIds =
      item.kind === "whiteboard" ? [item.id] : descendants.owned.whiteboardIds;
    const folderIds =
      item.kind === "whiteboard" ? [] : [item.id, ...descendants.owned.folderIds];

    await retainAccess(tx, sourceOwnerId, performedById, whiteboardIds, { tree, ids: folderIds });

    let moved = 0;
    if (whiteboardIds.length > 0) {
      const r = await tx.whiteboard.updateMany({
        where: { id: { in: whiteboardIds }, deletedAt: null },
        data: { ownerId: recipientId },
      });
      moved += r.count;
    }
    if (folderIds.length > 0) {
      const r =
        tree === "whiteboard"
          ? await tx.whiteboardFolder.updateMany({
              where: { id: { in: folderIds }, deletedAt: null },
              data: { ownerId: recipientId },
            })
          : await tx.diagramFolder.updateMany({
              where: { id: { in: folderIds }, deletedAt: null },
              data: { ownerId: recipientId },
            });
      moved += r.count;
    }

    await dropRedundantShares(tx, recipientId, whiteboardIds, { tree, ids: folderIds });

    const movedItems = [
      ...whiteboardIds.map((id) => ({ type: "whiteboard", id })),
      ...folderIds.map((id) => ({ type: `${tree}_folder`, id })),
    ];
    const leftBehindCount = countOf(descendants.others);

    const record = await tx.ownershipTransfer.create({
      data: {
        workspaceId: item.workspaceId,
        rootType: ROOT_TYPE[item.kind],
        rootId: item.id,
        sourceOwnerId,
        recipientId,
        performedById,
        // Counted from what the transaction actually changed, never from the
        // preview — a count taken beforehand can disagree with what happened.
        movedCount: moved,
        leftBehindCount,
        movedItems,
      },
      select: { id: true },
    });

    return {
      data: {
        movedCount: moved,
        leftBehindCount,
        retainedAccess: whiteboardIds.length + folderIds.length > 0,
        transferId: record.id,
        workspaceId: item.workspaceId,
        sourceOwnerId,
      },
    };
  });
}

/**
 * What a transfer would move (FR-014).
 *
 * Gated exactly like the transfer itself: the counts disclose how much someone
 * owns, so this is not a weaker permission.
 */
export async function previewTransfer(
  prisma: PrismaClient,
  performedById: string,
  target: TransferTarget,
): Promise<ServiceResult<TransferPreview>> {
  const item = await loadTarget(prisma, target);
  if (!item || (await isClosed(prisma, performedById, target))) return { error: "NOT_FOUND", message: "Not found" };

  const allowed = await resolveTransferAuthority(prisma, performedById, item);
  if (!allowed) {
    return {
      error: "FORBIDDEN",
      message: "Only the owner or a workspace administrator can transfer this",
    };
  }

  const owner = await prisma.user.findFirst({
    where: { id: item.ownerId },
    select: { id: true, name: true },
  });

  if (item.kind === "whiteboard") {
    return {
      data: {
        rootType: ROOT_TYPE[item.kind],
        sourceOwner: { id: item.ownerId, name: owner?.name ?? null },
        movedCount: 1,
        leftBehindCount: 0,
        isEstimate: true,
      },
    };
  }

  const tree: FolderTree = item.kind === "diagram_folder" ? "diagram" : "whiteboard";
  const d = await collectDescendants(prisma, tree, item.id, item.ownerId);
  return {
    data: {
      rootType: ROOT_TYPE[item.kind],
      sourceOwner: { id: item.ownerId, name: owner?.name ?? null },
      movedCount: countOf(d.owned) + 1, // +1 for the folder itself
      leftBehindCount: countOf(d.others),
      isEstimate: true,
    },
  };
}
