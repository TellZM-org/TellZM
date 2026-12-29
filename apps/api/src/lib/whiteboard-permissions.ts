/**
 * Feature 057 — single permission resolver for whiteboards.
 *
 * Branches on whether the whiteboard is page-anchored or library:
 *   - Page-anchored: follow the page via checkPageAccess(), also for the
 *     board's owner (spec 086 R15): a board on a closed page is closed
 *   - Library: consult WhiteboardPermission rows; owner always has EDIT.
 *
 * Soft-deleted whiteboards return NONE, unless `withDeleted` asks who had them.
 */
import type { PrismaClient } from "@prisma/client";
import type { WhiteboardAccessLevel } from "@axon/shared-types";
import { checkPageAccess } from "../services/page/page-permission.service.js";
import { getFolderAccess } from "./folder-permissions.js";
import { isActiveWorkspaceMember } from "./workspace-guard.js";

/**
 * Whether the page a board stands on can be read; a library board stands on none. Deleted pages count like live ones:
 * a deleted board or page has its own answer, a closed one answers like a missing id.
 */
export async function boardPageIsOpen(prisma: PrismaClient, userId: string, homePageId: string | null): Promise<boolean> {
  return homePageId === null || checkPageAccess(prisma, homePageId, userId, "view", { allowDeleted: true });
}

export async function getWhiteboardAccess(
  prisma: PrismaClient,
  userId: string,
  whiteboardId: string,
  opts?: { withDeleted?: boolean },
): Promise<WhiteboardAccessLevel> {
  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: {
      id: true,
      workspaceId: true,
      ownerId: true,
      kind: true,
      deletedAt: true,
      homePageId: true,
      parentDiagramFolderId: true,
      parentWhiteboardFolderId: true,
      perms: { select: { subjectType: true, subjectId: true, level: true } },
    },
  });
  if (!wb || (wb.deletedAt && !opts?.withDeleted)) return "NONE";

  // R5 gate (mirrors the REST route guard and folder-permissions' WORKSPACE
  // rule): every path below — owner shortcut, USER and TEAM grants, WORKSPACE
  // grants — counts only while the caller is an ACTIVE member of the
  // whiteboard's live workspace. Previously a WORKSPACE grant matched on
  // `subjectId === workspaceId` alone, i.e. every signed-in user on earth.
  const memberOk = await isActiveWorkspaceMember(prisma, wb.workspaceId, userId);

  // 1. Owner has edit — while a fully active member of the board's workspace
  //    who can read the page the board stands on
  if (wb.ownerId === userId && memberOk) {
    return (await boardPageIsOpen(prisma, userId, wb.homePageId)) ? "EDIT" : "NONE";
  }

  // 2. Page-anchored: defer to PagePermission resolver (it applies its own
  //    active-membership gate for non-owner callers)
  if (wb.homePageId) {
    const page = { allowDeleted: opts?.withDeleted === true };
    const canEdit = await checkPageAccess(prisma, wb.homePageId, userId, "edit", page);
    if (canEdit) return "EDIT";
    const canView = await checkPageAccess(prisma, wb.homePageId, userId, "view", page);
    return canView ? "VIEW" : "NONE";
  }

  // 3. Library: consult WhiteboardPermission rows directly on the whiteboard.
  //    All grant kinds require the R5 membership above — a WORKSPACE grant
  //    addresses the board's own workspace, so it confers nothing on callers
  //    who are not active members of it.
  const teams = await prisma.teamMember.findMany({
    where: { userId },
    select: { teamId: true },
  });
  const userTeamIds = new Set(teams.map((t) => t.teamId));

  let best: WhiteboardAccessLevel = "NONE";
  if (memberOk) {
    for (const p of wb.perms) {
      const matches =
        (p.subjectType === "USER" && p.subjectId === userId) ||
        (p.subjectType === "TEAM" && userTeamIds.has(p.subjectId)) ||
        (p.subjectType === "WORKSPACE" && p.subjectId === wb.workspaceId);
      if (!matches) continue;
      if (p.level === "EDIT") return "EDIT"; // short-circuit
      if (p.level === "VIEW") best = "VIEW";
    }
  }

  // 4. Library: walk the parent folder chain. Folder grants are inherited
  //    by every descendant whiteboard, so a child can still gain access
  //    through a more permissive ancestor grant. The most permissive of
  //    direct grants vs. folder chain wins. (Folder grants apply their own
  //    R5 membership rules.)
  const folderKind = wb.kind === "diagram" ? "diagram" : "whiteboard";
  const folderId = wb.kind === "diagram" ? wb.parentDiagramFolderId : wb.parentWhiteboardFolderId;
  if (folderId) {
    const folderLevel = await getFolderAccess(prisma, userId, folderKind, folderId);
    if (folderLevel === "EDIT") return "EDIT";
    if (folderLevel === "VIEW" && best === "NONE") best = "VIEW";
  }
  return best;
}

export async function canViewWhiteboard(
  prisma: PrismaClient,
  userId: string,
  whiteboardId: string,
): Promise<boolean> {
  return (await getWhiteboardAccess(prisma, userId, whiteboardId)) !== "NONE";
}

export async function canEditWhiteboard(
  prisma: PrismaClient,
  userId: string,
  whiteboardId: string,
): Promise<boolean> {
  return (await getWhiteboardAccess(prisma, userId, whiteboardId)) === "EDIT";
}
