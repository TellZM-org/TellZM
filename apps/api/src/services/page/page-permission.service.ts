import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PagePermissionDTO } from "@axon/shared-types";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { notifyPageAccessChanged } from "./live/access-notify.js";

const LEVEL_HIERARCHY: Record<string, number> = {
  view: 0,
  comment: 1,
  edit: 2,
  full: 3,
  admin: 3, // alias
};

type PermissionRow = Prisma.PagePermissionGetPayload<{
  include: { grantedBy: { select: { name: true } } };
}>;

function permToDTO(row: PermissionRow): PagePermissionDTO {
  return {
    id: row.id,
    pageId: row.pageId,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    level: row.level,
    grantedById: row.grantedById,
    grantedByName: row.grantedBy.name ?? undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

// ─── Check Access ───────────────────────────────────────────

export async function checkPageAccess(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
  minLevel: "view" | "comment" | "edit" | "admin",
  opts?: { allowDeleted?: boolean },
): Promise<boolean> {
  // `allowDeleted` lets callers that legitimately act on a soft-deleted page
  // (e.g. restore) still run the full membership/permission check; default
  // keeps the deletedAt:null filter so every existing caller is unchanged.
  const page = await prisma.page.findFirst({
    where: { id: pageId, ...(opts?.allowDeleted ? {} : { deletedAt: null }) },
    select: { workspaceId: true, ownerId: true },
  });
  if (!page) return false;

  // Owner shortcut — only while the owner is an ACTIVE member of the page's
  // LIVE workspace (spec 078 R5): a deactivated owner, an owner whose
  // membership was removed, or an owner of a soft-deleted workspace holds no
  // page access here.
  if (page.ownerId === userId && (await isActiveWorkspaceMember(prisma, page.workspaceId, userId))) {
    return true;
  }

  // Workspace admin/owner bypass
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: page.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return false;
  if (member.role === "OWNER" || member.role === "ADMIN") return true;

  // Check explicit PagePermission for user
  const userPerm = await prisma.pagePermission.findFirst({
    where: { pageId, subjectType: "user", subjectId: userId },
  });
  if (userPerm && (LEVEL_HIERARCHY[userPerm.level] ?? -1) >= (LEVEL_HIERARCHY[minLevel] ?? 0)) {
    return true;
  }

  // Check workspace-level permission
  const workspacePerm = await prisma.pagePermission.findFirst({
    where: { pageId, subjectType: "workspace", subjectId: page.workspaceId },
  });
  if (workspacePerm && (LEVEL_HIERARCHY[workspacePerm.level] ?? -1) >= (LEVEL_HIERARCHY[minLevel] ?? 0)) {
    return true;
  }

  // Check team-level permissions
  const teams = await prisma.teamMember.findMany({
    where: { userId },
    select: { teamId: true },
  });
  if (teams.length > 0) {
    const teamIds = teams.map((t) => t.teamId);
    const teamPerm = await prisma.pagePermission.findFirst({
      where: { pageId, subjectType: "team", subjectId: { in: teamIds } },
      orderBy: { level: "desc" },
    });
    if (teamPerm && (LEVEL_HIERARCHY[teamPerm.level] ?? -1) >= (LEVEL_HIERARCHY[minLevel] ?? 0)) {
      return true;
    }
  }

  // For workspace members with no explicit permission, grant view access by default
  if (minLevel === "view") return true;

  return false;
}

// ─── Grant Permission ───────────────────────────────────────

export async function grantPermission(
  prisma: PrismaClient,
  input: {
    pageId: string;
    subjectType: string;
    subjectId: string;
    level: string;
    grantedById: string;
  },
): Promise<ServiceResult<PagePermissionDTO>> {
  const page = await prisma.page.findFirst({ where: { id: input.pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // A workspace-wide grant must name the page's OWN workspace (spec 078): a
  // foreign workspace id as the subject would hand the page to every member of
  // another workspace. Answered like a missing page — no existence oracle.
  if (input.subjectType === "workspace" && input.subjectId !== page.workspaceId) {
    return { error: "NOT_FOUND", message: "Page not found" };
  }

  if (input.subjectType === "user") {
    if (input.subjectId === page.ownerId) {
      return {
        error: "INVALID_SUBJECT",
        message: "The page owner already has full access — choose someone else.",
      };
    }
    if (input.subjectId === input.grantedById) {
      return {
        error: "INVALID_SUBJECT",
        message: "You already have access through your membership — choose someone else.",
      };
    }
    const member = await prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: page.workspaceId, userId: input.subjectId },
        isActive: true,
        workspace: { deletedAt: null },
      },
    });
    if (!member) {
      return {
        error: "INVALID_SUBJECT",
        message: "That person is not an active member of this workspace.",
      };
    }
  } else if (input.subjectType === "team") {
    const team = await prisma.team.findFirst({
      where: { id: input.subjectId, workspaceId: page.workspaceId },
    });
    if (!team) {
      return {
        error: "INVALID_SUBJECT",
        message: "That team does not belong to this workspace.",
      };
    }
  }

  const perm = await prisma.pagePermission.upsert({
    where: {
      pageId_subjectType_subjectId: {
        pageId: input.pageId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
      },
    },
    update: { level: input.level, grantedById: input.grantedById },
    create: {
      pageId: input.pageId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      level: input.level,
      grantedById: input.grantedById,
    },
    include: { grantedBy: { select: { name: true } } },
  });

  // Sockets already in the page's live room re-check their access now.
  notifyPageAccessChanged(input.pageId);

  return { data: permToDTO(perm) };
}

// ─── Revoke Permission ──────────────────────────────────────

export async function revokePermission(
  prisma: PrismaClient,
  permissionId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const perm = await prisma.pagePermission.findUnique({ where: { id: permissionId } });
  if (!perm) return { error: "NOT_FOUND", message: "Permission not found" };

  await prisma.pagePermission.delete({ where: { id: permissionId } });
  notifyPageAccessChanged(perm.pageId);
  return { data: { deleted: true } };
}

// ─── List Permissions ───────────────────────────────────────

export async function listPermissions(
  prisma: PrismaClient,
  pageId: string,
): Promise<ServiceResult<PagePermissionDTO[]>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const perms = await prisma.pagePermission.findMany({
    where: { pageId },
    include: { grantedBy: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });

  return { data: perms.map(permToDTO) };
}

// ─── Guard helpers (spec 078) ───────────────────────────────

/**
 * Workspace resolver for the restore route: a soft-deleted page still resolves
 * for its members (restore targets deleted pages, which the plain resolver
 * 404s). Missing rows return null. Same shape as the lib/workspace-guard.ts
 * resolvers, which cannot host it here without editing that file.
 */
export async function resolvePageAnyState(
  prisma: PrismaClient,
  id: string,
): Promise<{ workspaceId: string } | null> {
  const row = await prisma.page.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
}

/**
 * Every other id in a /pages/:pageId/... URL must name a row of THAT page
 * (access-control.md §2 item 4), else the guard answers its uniform 404.
 * Used by the pages route plugin's workspaceGuard `belongs`.
 */
export async function subresourcesBelongToPage(
  prisma: PrismaClient,
  pageId: string,
  ids: {
    blockId?: string;
    permissionId?: string;
    commentId?: string;
    submissionId?: string;
  },
): Promise<boolean> {
  if (ids.blockId) {
    const block = await prisma.pageBlock.findFirst({
      where: { id: ids.blockId, pageId },
      select: { id: true },
    });
    if (!block) return false;
  }
  if (ids.permissionId) {
    const perm = await prisma.pagePermission.findFirst({
      where: { id: ids.permissionId, pageId },
      select: { id: true },
    });
    if (!perm) return false;
  }
  if (ids.commentId) {
    const comment = await prisma.pageComment.findFirst({
      where: { id: ids.commentId, pageId, deletedAt: null },
      select: { id: true },
    });
    if (!comment) return false;
  }
  if (ids.submissionId) {
    const submission = await prisma.formSubmission.findFirst({
      where: { id: ids.submissionId, pageId, ...(ids.blockId ? { blockId: ids.blockId } : {}) },
      select: { id: true },
    });
    if (!submission) return false;
  }
  return true;
}
