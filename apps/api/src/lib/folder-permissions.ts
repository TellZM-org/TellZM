/**
 * Permission resolution for diagram / whiteboard library folders.
 *
 * Walks the parent chain from `folderId` toward the root, returning the
 * most permissive level any explicit grant on the chain confers on the
 * user (directly, via a team, or via the WORKSPACE-wide grant). Owners
 * of any folder on the chain have EDIT. EDIT short-circuits the walk.
 */
import type { PrismaClient } from "@prisma/client";
import { isActiveWorkspaceMember } from "./workspace-guard.js";

export type FolderKind = "diagram" | "whiteboard";
/**
 * Levels (most permissive → least):
 *   EDIT          — see + edit every item in the folder + manage sharing.
 *   VIEW          — see every item; cannot edit.
 *   FOLDER_ACCESS — see the folder in nav and create new items in it, but
 *                   does NOT grant view of items other people own.
 *   NONE          — no access.
 */
export type FolderAccessLevel = "NONE" | "FOLDER_ACCESS" | "VIEW" | "EDIT";

const LEVEL_RANK: Record<FolderAccessLevel, number> = { NONE: 0, FOLDER_ACCESS: 1, VIEW: 2, EDIT: 3 };
function isLevel(s: string): s is FolderAccessLevel {
  return s === "EDIT" || s === "VIEW" || s === "FOLDER_ACCESS" || s === "NONE";
}
function higher(a: FolderAccessLevel, b: FolderAccessLevel): FolderAccessLevel {
  return LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b;
}

type FolderRow = {
  id: string;
  workspaceId: string;
  ownerId: string;
  parentId: string | null;
  deletedAt: Date | null;
};

async function loadFolder(prisma: PrismaClient, kind: FolderKind, folderId: string): Promise<FolderRow | null> {
  if (kind === "diagram") {
    return prisma.diagramFolder.findUnique({
      where: { id: folderId },
      select: { id: true, workspaceId: true, ownerId: true, parentId: true, deletedAt: true },
    });
  }
  return prisma.whiteboardFolder.findUnique({
    where: { id: folderId },
    select: { id: true, workspaceId: true, ownerId: true, parentId: true, deletedAt: true },
  });
}

export async function getFolderAccess(
  prisma: PrismaClient,
  userId: string,
  kind: FolderKind,
  folderId: string | null,
): Promise<FolderAccessLevel> {
  if (!folderId) return "NONE";

  const teams = await prisma.teamMember.findMany({
    where: { userId },
    select: { teamId: true },
  });
  const userTeamIds = new Set(teams.map((t) => t.teamId));

  // Walk the parent chain. 32-step safety cap.
  let best: FolderAccessLevel = "NONE";
  let cursor: string | null = folderId;
  for (let i = 0; i < 32 && cursor; i++) {
    const folder = await loadFolder(prisma, kind, cursor);
    if (!folder || folder.deletedAt) return best;
    if (folder.ownerId === userId) return "EDIT";

    const grants = await prisma.folderPermission.findMany({
      where:
        kind === "diagram"
          ? { diagramFolderId: folder.id }
          : { whiteboardFolderId: folder.id },
      select: { subjectType: true, subjectId: true, level: true },
    });
    for (const g of grants) {
      // A WORKSPACE-wide grant addresses the folder to workspace `g.subjectId`;
      // it confers nothing on callers who are not ACTIVE members of that
      // workspace (isActive + workspace not deleted) — previously it matched
      // every signed-in user, which is the §4 library-folders hole.
      const matches =
        (g.subjectType === "USER" && g.subjectId === userId) ||
        (g.subjectType === "TEAM" && userTeamIds.has(g.subjectId)) ||
        (g.subjectType === "WORKSPACE" &&
          g.subjectId === folder.workspaceId &&
          (await isActiveWorkspaceMember(prisma, g.subjectId, userId)));
      if (!matches) continue;
      const lvl = isLevel(g.level) ? g.level : "NONE";
      if (lvl === "EDIT") return "EDIT";
      best = higher(best, lvl);
    }
    cursor = folder.parentId;
  }
  return best;
}

export async function canViewFolder(
  prisma: PrismaClient,
  userId: string,
  kind: FolderKind,
  folderId: string,
): Promise<boolean> {
  return (await getFolderAccess(prisma, userId, kind, folderId)) !== "NONE";
}

export async function canEditFolder(
  prisma: PrismaClient,
  userId: string,
  kind: FolderKind,
  folderId: string,
): Promise<boolean> {
  return (await getFolderAccess(prisma, userId, kind, folderId)) === "EDIT";
}

/**
 * workspaceGuard resolver for :folderId on /library/:kind/folders/:folderId.
 * The WorkspaceResolver signature cannot see the `:kind` param, so both
 * folder models are probed (ids are globally unique in practice; diagram is
 * checked first). Null on missing OR soft-deleted, like every other resolver.
 * Lives here rather than workspace-guard.ts because the kind axis exists only
 * in the folder family; the route's guard passes this as its `folderId`
 * resolver.
 */
export async function resolveLibraryFolder(
  prisma: PrismaClient,
  folderId: string,
): Promise<{ workspaceId: string } | null> {
  const diagram = await prisma.diagramFolder.findUnique({
    where: { id: folderId },
    select: { workspaceId: true, deletedAt: true },
  });
  if (diagram) {
    return diagram.deletedAt === null ? { workspaceId: diagram.workspaceId } : null;
  }
  const whiteboard = await prisma.whiteboardFolder.findUnique({
    where: { id: folderId },
    select: { workspaceId: true, deletedAt: true },
  });
  return whiteboard && whiteboard.deletedAt === null
    ? { workspaceId: whiteboard.workspaceId }
    : null;
}

/**
 * Cycle-detection helper for folder moves. Returns true when `candidateParentId`
 * is `folderId` itself or any descendant of `folderId`.
 */
export async function isDescendant(
  prisma: PrismaClient,
  kind: FolderKind,
  folderId: string,
  candidateParentId: string,
): Promise<boolean> {
  if (folderId === candidateParentId) return true;
  let cursor: string | null = candidateParentId;
  for (let i = 0; i < 32 && cursor; i++) {
    if (cursor === folderId) return true;
    const f = await loadFolder(prisma, kind, cursor);
    cursor = f?.parentId ?? null;
  }
  return false;
}
