import type { MemberRole, PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PagePermissionDTO } from "@axon/shared-types";
import { factsOf, loadAccessSnapshot, opensProject, type PageAccess } from "../project-access/index.js";
import { notifyPageAccessChanged } from "./live/access-notify.js";

const LEVEL_HIERARCHY: Record<string, number> = {
  view: 0,
  comment: 1,
  edit: 2,
  full: 3,
  admin: 3, // alias
};
const NO_ACCESS = -1;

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

/**
 * What each of these people may do with a page, as a level of LEVEL_HIERARCHY. People who may not open it are missing.
 *
 * Only active members of the page's live workspace have access at all (spec 078 R5). A page of a project follows the
 * project (spec 086 R15): while the project is closed to a person, only a share of the page itself opens it, with the
 * person, one of their teams or the whole workspace. The author and admins have no exception there. Otherwise the author,
 * owners and admins may do everything, and every member may read.
 */
async function pageLevels(
  prisma: PrismaClient,
  pageId: string,
  userIds: readonly string[],
  live: { deletedAt?: null },
): Promise<Map<string, number>> {
  const levels = new Map<string, number>();
  const page = await prisma.page.findFirst({
    where: { id: pageId, ...live },
    select: { workspaceId: true, ownerId: true, projectId: true },
  });
  if (!page) return levels;

  // A page stays when its project is deleted; whoever could open the project keeps it.
  const [snapshot, shares] = await Promise.all([
    loadAccessSnapshot(prisma, page.workspaceId, { userIds, withDeletedProjects: true }),
    prisma.pagePermission.findMany({ where: { pageId }, select: { subjectType: true, subjectId: true, level: true } }),
  ]);
  const teamIds = shares.filter((share) => share.subjectType === "team").map((share) => share.subjectId);
  const inTeams =
    teamIds.length === 0
      ? []
      : await prisma.teamMember.findMany({
          where: { teamId: { in: teamIds }, userId: { in: [...userIds] } },
          select: { teamId: true, userId: true },
        });

  for (const userId of new Set(userIds)) {
    const facts = factsOf(snapshot, userId);
    const person = snapshot.people.get(userId);
    if (facts === null || person === undefined) continue;
    let level = NO_ACCESS;
    if (page.projectId === null || opensProject(facts, page.projectId)) {
      level = page.ownerId === userId || person.administrator ? LEVEL_HIERARCHY["full"]! : LEVEL_HIERARCHY["view"]!;
    }
    for (const share of shares) {
      const reaches =
        (share.subjectType === "user" && share.subjectId === userId) ||
        (share.subjectType === "workspace" && share.subjectId === page.workspaceId) ||
        (share.subjectType === "team" && inTeams.some((row) => row.teamId === share.subjectId && row.userId === userId));
      if (reaches) level = Math.max(level, LEVEL_HIERARCHY[share.level] ?? NO_ACCESS);
    }
    if (level > NO_ACCESS) levels.set(userId, level);
  }
  return levels;
}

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
  const levels = await pageLevels(prisma, pageId, [userId], opts?.allowDeleted ? {} : { deletedAt: null });
  return (levels.get(userId) ?? NO_ACCESS) >= LEVEL_HIERARCHY[minLevel]!;
}

/** The condition for the pages `checkPageAccess` lets this member edit; `access` is their own. */
export async function editablePageWhere(prisma: PrismaClient, access: PageAccess, member: { userId: string; role: MemberRole }): Promise<Prisma.PageWhereInput> {
  const { userId, role } = member;
  const anyMaker = role === "OWNER" || role === "ADMIN";
  // Prisma drops an empty condition inside OR, so "every page" has to be said here.
  if (anyMaker && access.all) return {};
  const teams = await prisma.teamMember.findMany({ where: { userId, team: { workspaceId: access.workspaceId } }, select: { teamId: true } });
  const own: Prisma.PageWhereInput = anyMaker ? {} : { ownerId: userId };
  if (!access.all) own.OR = [{ projectId: null }, { projectId: { in: access.projectIds } }];
  const levels = Object.keys(LEVEL_HIERARCHY).filter((level) => LEVEL_HIERARCHY[level]! >= LEVEL_HIERARCHY["edit"]!);
  return {
    OR: [
      own,
      {
        permissions: {
          some: {
            level: { in: levels },
            OR: [
              { subjectType: "user", subjectId: userId },
              { subjectType: "workspace", subjectId: access.workspaceId },
              { subjectType: "team", subjectId: { in: teams.map((row) => row.teamId) } },
            ],
          },
        },
      },
    ],
  };
}

/** Which of these people can read the page: for messages about it. */
export async function whoCanReadPage(prisma: PrismaClient, pageId: string, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  return new Set((await pageLevels(prisma, pageId, userIds, { deletedAt: null })).keys());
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

/** `opens` of the workspace guard: a page the person cannot read answers like a missing one (spec 086 R15). */
export function pageInUrlOpens(opts?: { allowDeleted?: boolean }) {
  return async (prisma: PrismaClient, params: Record<string, string | undefined>, userId: string): Promise<boolean> =>
    params["pageId"] === undefined || checkPageAccess(prisma, params["pageId"], userId, "view", opts);
}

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
