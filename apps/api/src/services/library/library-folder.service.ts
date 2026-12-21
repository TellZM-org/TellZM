/**
 * Library folder CRUD + permission grants for diagrams and whiteboards.
 * Both kinds share the same shape — the `kind` argument selects which
 * underlying model to operate on.
 */
import type { PrismaClient } from "@prisma/client";
import {
  canEditFolder,
  isDescendant,
  type FolderKind,
} from "../../lib/folder-permissions.js";

type Ctx = { userId: string };

type ServiceErr = { code: string; message: string };
type Result<T> = { ok: true; data: T } | { ok: false; error: ServiceErr };

export type FolderDTO = {
  id: string;
  kind: FolderKind;
  workspaceId: string;
  parentId: string | null;
  name: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
};

export type FolderPermissionLevel = "FOLDER_ACCESS" | "VIEW" | "EDIT";

export type FolderPermissionDTO = {
  id: string;
  folderKind: FolderKind;
  folderId: string;
  subjectType: "USER" | "TEAM" | "WORKSPACE";
  subjectId: string;
  level: FolderPermissionLevel;
  grantedById: string;
  grantedAt: string;
};

const VALID_SUBJECT_TYPES = new Set(["USER", "TEAM", "WORKSPACE"]);
const VALID_LEVELS = new Set(["VIEW", "EDIT", "FOLDER_ACCESS"]);

function toFolderDto(kind: FolderKind, row: {
  id: string;
  workspaceId: string;
  parentId: string | null;
  name: string;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}): FolderDTO {
  return {
    id: row.id,
    kind,
    workspaceId: row.workspaceId,
    parentId: row.parentId,
    name: row.name,
    ownerId: row.ownerId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function findFolder(prisma: PrismaClient, kind: FolderKind, id: string) {
  return kind === "diagram"
    ? prisma.diagramFolder.findUnique({ where: { id } })
    : prisma.whiteboardFolder.findUnique({ where: { id } });
}

export async function listFolders(
  prisma: PrismaClient,
  ctx: Ctx,
  kind: FolderKind,
  workspaceId: string,
): Promise<Result<FolderDTO[]>> {
  const rows =
    kind === "diagram"
      ? await prisma.diagramFolder.findMany({
          where: { workspaceId, deletedAt: null },
          orderBy: [{ parentId: "asc" }, { name: "asc" }],
        })
      : await prisma.whiteboardFolder.findMany({
          where: { workspaceId, deletedAt: null },
          orderBy: [{ parentId: "asc" }, { name: "asc" }],
        });

  // Workspace owners/admins always see every folder.
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId: ctx.userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  const isAdmin = !!member && (member.role === "OWNER" || member.role === "ADMIN");

  if (isAdmin) {
    return { ok: true, data: rows.map((r) => toFolderDto(kind, r)) };
  }

  // Otherwise build the visible set: folders the user owns + every folder
  // mentioned in a grant matching the user + all descendants of those
  // (inheritance flows down).
  const teamMemberships = await prisma.teamMember.findMany({
    where: { userId: ctx.userId },
    select: { teamId: true },
  });
  const teamIds = teamMemberships.map((t) => t.teamId);

  const grantRows = await prisma.folderPermission.findMany({
    where: {
      AND: [
        kind === "diagram"
          ? { diagramFolderId: { not: null } }
          : { whiteboardFolderId: { not: null } },
        {
          OR: [
            { subjectType: "USER", subjectId: ctx.userId },
            { subjectType: "TEAM", subjectId: { in: teamIds.length > 0 ? teamIds : [""] } },
            { subjectType: "WORKSPACE", subjectId: workspaceId },
          ],
        },
      ],
    },
    select: { diagramFolderId: true, whiteboardFolderId: true },
  });
  const grantedFolderIds = new Set<string>();
  for (const g of grantRows) {
    const id = kind === "diagram" ? g.diagramFolderId : g.whiteboardFolderId;
    if (id) grantedFolderIds.add(id);
  }

  // Owned folders
  const ownedIds = rows.filter((r) => r.ownerId === ctx.userId).map((r) => r.id);

  const seedIds = new Set<string>([...grantedFolderIds, ...ownedIds]);

  // Build parent → children index for descendant traversal.
  const childrenByParent = new Map<string, typeof rows>();
  for (const f of rows) {
    if (!f.parentId) continue;
    if (!childrenByParent.has(f.parentId)) childrenByParent.set(f.parentId, []);
    childrenByParent.get(f.parentId)!.push(f);
  }

  const visible = new Set<string>();
  const stack = [...seedIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visible.has(id)) continue;
    visible.add(id);
    const kids = childrenByParent.get(id) ?? [];
    for (const k of kids) stack.push(k.id);
  }

  return { ok: true, data: rows.filter((r) => visible.has(r.id)).map((r) => toFolderDto(kind, r)) };
}

export async function createFolder(
  prisma: PrismaClient,
  ctx: Ctx,
  kind: FolderKind,
  workspaceId: string,
  input: { name: string; parentId?: string | null },
): Promise<Result<FolderDTO>> {
  const name = input.name.trim();
  if (!name || name.length > 120) {
    return { ok: false, error: { code: "VALIDATION", message: "name must be 1-120 chars" } };
  }

  // Any active workspace member may create a top-level "personal" folder.
  // The new folder is owned by the creator, so only they see it until they
  // explicitly share it via the folder permissions dialog.
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId: ctx.userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member || !member.isActive) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Not an active workspace member" } };
  }

  if (input.parentId) {
    const parent = await findFolder(prisma, kind, input.parentId);
    if (!parent || parent.deletedAt || parent.workspaceId !== workspaceId) {
      return { ok: false, error: { code: "NOT_FOUND", message: "Parent folder not found" } };
    }
    // Sub-folders require EDIT on the parent. FOLDER_ACCESS users can only
    // create personal folders at the root (which they own and can share).
    if (!(await canEditFolder(prisma, ctx.userId, kind, input.parentId))) {
      return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on parent folder" } };
    }
  }
  const row =
    kind === "diagram"
      ? await prisma.diagramFolder.create({
          data: { workspaceId, name, parentId: input.parentId ?? null, ownerId: ctx.userId },
        })
      : await prisma.whiteboardFolder.create({
          data: { workspaceId, name, parentId: input.parentId ?? null, ownerId: ctx.userId },
        });
  return { ok: true, data: toFolderDto(kind, row) };
}

export async function updateFolder(
  prisma: PrismaClient,
  ctx: Ctx,
  kind: FolderKind,
  folderId: string,
  patch: { name?: string; parentId?: string | null },
): Promise<Result<FolderDTO>> {
  const existing = await findFolder(prisma, kind, folderId);
  if (!existing || existing.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Folder not found" } };
  }
  if (!(await canEditFolder(prisma, ctx.userId, kind, folderId))) {
    return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on folder" } };
  }
  if (patch.parentId !== undefined) {
    if (patch.parentId && patch.parentId !== existing.parentId) {
      if (await isDescendant(prisma, kind, folderId, patch.parentId)) {
        return { ok: false, error: { code: "VALIDATION", message: "Cannot move folder under one of its descendants" } };
      }
      const parent = await findFolder(prisma, kind, patch.parentId);
      if (!parent || parent.deletedAt || parent.workspaceId !== existing.workspaceId) {
        return { ok: false, error: { code: "NOT_FOUND", message: "Parent folder not found" } };
      }
      if (!(await canEditFolder(prisma, ctx.userId, kind, patch.parentId))) {
        return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on target parent" } };
      }
    }
  }
  const data: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n || n.length > 120) {
      return { ok: false, error: { code: "VALIDATION", message: "name must be 1-120 chars" } };
    }
    data.name = n;
  }
  if (patch.parentId !== undefined) data.parentId = patch.parentId ?? null;

  const row =
    kind === "diagram"
      ? await prisma.diagramFolder.update({ where: { id: folderId }, data })
      : await prisma.whiteboardFolder.update({ where: { id: folderId }, data });
  return { ok: true, data: toFolderDto(kind, row) };
}

export async function deleteFolder(
  prisma: PrismaClient,
  ctx: Ctx,
  kind: FolderKind,
  folderId: string,
): Promise<Result<{ id: string }>> {
  const existing = await findFolder(prisma, kind, folderId);
  if (!existing || existing.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Folder not found" } };
  }
  if (!(await canEditFolder(prisma, ctx.userId, kind, folderId))) {
    return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on folder" } };
  }
  // Soft-delete the folder itself. Children stay in place (orphan parentId)
  // and Whiteboards rooted here keep their parentFolderId; the resolver
  // treats deleted folders as no-grants so access falls back to the
  // surviving chain.
  if (kind === "diagram") {
    await prisma.diagramFolder.update({ where: { id: folderId }, data: { deletedAt: new Date() } });
  } else {
    await prisma.whiteboardFolder.update({ where: { id: folderId }, data: { deletedAt: new Date() } });
  }
  return { ok: true, data: { id: folderId } };
}

// ─── Permissions ──────────────────────────────────────────────────────

export async function listFolderPermissions(
  prisma: PrismaClient,
  ctx: Ctx,
  kind: FolderKind,
  folderId: string,
): Promise<Result<FolderPermissionDTO[]>> {
  const existing = await findFolder(prisma, kind, folderId);
  if (!existing || existing.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Folder not found" } };
  }
  if (!(await canEditFolder(prisma, ctx.userId, kind, folderId))) {
    return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on folder" } };
  }
  const rows = await prisma.folderPermission.findMany({
    where: kind === "diagram" ? { diagramFolderId: folderId } : { whiteboardFolderId: folderId },
    orderBy: { createdAt: "asc" },
  });
  return {
    ok: true,
    data: rows.map((r) => ({
      id: r.id,
      folderKind: kind,
      folderId,
      subjectType: r.subjectType as "USER" | "TEAM" | "WORKSPACE",
      subjectId: r.subjectId,
      level: r.level as FolderPermissionLevel,
      grantedById: r.grantedById,
      grantedAt: r.createdAt.toISOString(),
    })),
  };
}

export async function grantFolderPermission(
  prisma: PrismaClient,
  ctx: Ctx,
  kind: FolderKind,
  folderId: string,
  input: { subjectType: string; subjectId: string; level: string },
): Promise<Result<FolderPermissionDTO>> {
  if (!VALID_SUBJECT_TYPES.has(input.subjectType)) {
    return { ok: false, error: { code: "VALIDATION", message: "subjectType must be USER, TEAM, or WORKSPACE" } };
  }
  if (!VALID_LEVELS.has(input.level)) {
    return { ok: false, error: { code: "VALIDATION", message: "level must be VIEW or EDIT" } };
  }
  const existing = await findFolder(prisma, kind, folderId);
  if (!existing || existing.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Folder not found" } };
  }
  if (input.subjectType === "USER" && input.subjectId === existing.ownerId) {
    return { ok: false, error: { code: "VALIDATION", message: "Owner cannot be demoted" } };
  }
  if (!(await canEditFolder(prisma, ctx.userId, kind, folderId))) {
    return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on folder" } };
  }

  const row = await prisma.folderPermission.upsert({
    where:
      kind === "diagram"
        ? { diagramFolderId_subjectType_subjectId: { diagramFolderId: folderId, subjectType: input.subjectType, subjectId: input.subjectId } }
        : { whiteboardFolderId_subjectType_subjectId: { whiteboardFolderId: folderId, subjectType: input.subjectType, subjectId: input.subjectId } },
    create: {
      folderKind: kind,
      diagramFolderId: kind === "diagram" ? folderId : null,
      whiteboardFolderId: kind === "whiteboard" ? folderId : null,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      level: input.level,
      grantedById: ctx.userId,
    },
    update: { level: input.level, grantedById: ctx.userId },
  });
  return {
    ok: true,
    data: {
      id: row.id,
      folderKind: kind,
      folderId,
      subjectType: row.subjectType as "USER" | "TEAM" | "WORKSPACE",
      subjectId: row.subjectId,
      level: row.level as FolderPermissionLevel,
      grantedById: row.grantedById,
      grantedAt: row.createdAt.toISOString(),
    },
  };
}

export async function revokeFolderPermission(
  prisma: PrismaClient,
  ctx: Ctx,
  kind: FolderKind,
  folderId: string,
  permissionId: string,
): Promise<Result<{ id: string }>> {
  const existing = await findFolder(prisma, kind, folderId);
  if (!existing || existing.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Folder not found" } };
  }
  if (!(await canEditFolder(prisma, ctx.userId, kind, folderId))) {
    return { ok: false, error: { code: "FORBIDDEN", message: "No edit access on folder" } };
  }
  const grant = await prisma.folderPermission.findUnique({ where: { id: permissionId } });
  if (!grant) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Permission not found" } };
  }
  const onThisFolder =
    (kind === "diagram" && grant.diagramFolderId === folderId) ||
    (kind === "whiteboard" && grant.whiteboardFolderId === folderId);
  if (!onThisFolder) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Permission not found" } };
  }
  await prisma.folderPermission.delete({ where: { id: permissionId } });
  return { ok: true, data: { id: permissionId } };
}
