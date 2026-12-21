/**
 * Tenancy guards for the Spaces REST surface.
 *
 * The REST routes used to authenticate the caller (`request.user`) and then hand
 * a URL id straight to a service that looks the row up by id alone, so any
 * signed-in user could read, edit and delete another workspace's spaces,
 * entries, comments, tags, roles and pins. Two questions have to be answered
 * before a handler runs, and both are answered here so the route plugin can ask
 * them once, centrally, instead of every handler remembering to:
 *
 *   1. May THIS caller reach THIS space at all?          → `resolveReachableSpace`
 *   2. Do the other ids in the URL belong to that space? → `subresourcesBelongToSpace`
 *
 * (2) is the one a space-level check alone misses: a caller who legitimately
 * owns space S_B can address `/spaces/S_B/entries/<someone else's entry>`. The
 * space check passes; only verifying the entry against S_B's table catches it.
 *
 * "Reach" deliberately mirrors who can already use a space today — an active
 * workspace member, or a space creator / role holder — so it closes the
 * cross-workspace hole without changing what any legitimate user can do.
 * Per-role limits inside a workspace (viewer vs contributor vs manager) are a
 * separate, stricter policy and are not decided here.
 */
import type { PrismaClient } from "@prisma/client";
import { checkSpaceAccess } from "./space-role.service.js";

export type SpaceScope = { id: string; workspaceId: string; tableId: string };

/**
 * Where a user stands with a workspace:
 *   active      — a current member of a LIVE (not soft-deleted) workspace
 *   deactivated — has a membership row that was switched off (offboarded), OR
 *                 whose workspace itself was soft-deleted: both are off the
 *                 board and neither may fall through to the external path
 *   none        — never joined (e.g. an external collaborator handed one space)
 * "deactivated" and "none" are different people and must not be conflated: the
 * first has been removed on purpose, the second was never a member at all.
 */
export type MembershipState = "active" | "deactivated" | "none";

export async function workspaceMembershipState(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<MembershipState> {
  // The (workspaceId, userId) pair is unique — the codebase's usual membership
  // lookup (see project.service.ts), and an indexed single-row read.
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { isActive: true, workspace: { select: { deletedAt: true } } },
  });
  if (!member) return "none";
  // A soft-deleted workspace offboards everyone in it — mapped to
  // "deactivated" so a member can never fall through to the
  // external-collaborator path below.
  if (member.workspace.deletedAt !== null) return "deactivated";
  return member.isActive ? "active" : "deactivated";
}

export async function isActiveWorkspaceMember(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  return (await workspaceMembershipState(prisma, workspaceId, userId)) === "active";
}

/**
 * The live space, if the caller may reach it:
 *   - an active member of its workspace, or
 *   - someone with NO membership row who holds an explicit role on it (or created
 *     it) — an external collaborator. Production has such people, so this path
 *     must keep working.
 * A DEACTIVATED member is refused outright: the role / creator rows that outlive
 * an offboarding must not keep the door open.
 *
 * `null` for a missing space, a deleted space and a stranger's space alike, so a
 * probe cannot tell them apart.
 */
export async function resolveReachableSpace(
  prisma: PrismaClient,
  spaceId: string,
  userId: string,
): Promise<SpaceScope | null> {
  const space = await prisma.space.findFirst({
    where: { id: spaceId, deletedAt: null },
    select: { id: true, workspaceId: true, tableId: true, workspace: { select: { deletedAt: true } } },
  });
  // A space in a soft-deleted workspace is unreachable for EVERYONE — members,
  // the creator and role holders alike.
  if (!space || space.workspace.deletedAt !== null) return null;

  const state = await workspaceMembershipState(prisma, space.workspaceId, userId);
  if (state === "active") return space;
  if (state === "deactivated") return null;
  return (await checkSpaceAccess(prisma, spaceId, userId, "viewer")) ? space : null;
}

/**
 * May this user LIST / READ a workspace's spaces? Active members, plus an
 * external collaborator (no membership row) who holds a role on at least one live
 * space there — the same people who can already see those spaces in the list.
 * Creating anything still requires an active membership.
 */
export async function canReadWorkspaceSpaces(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  // A soft-deleted workspace is invisible to everyone — members and external
  // collaborators alike.
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { deletedAt: true },
  });
  if (!workspace || workspace.deletedAt !== null) return false;

  const state = await workspaceMembershipState(prisma, workspaceId, userId);
  if (state === "active") return true;
  if (state === "deactivated") return false;

  const direct = await prisma.spaceRole.findFirst({
    where: { subjectType: "user", subjectId: userId, space: { workspaceId, deletedAt: null } },
    select: { id: true },
  });
  if (direct) return true;

  const teams = await prisma.teamMember.findMany({ where: { userId }, select: { teamId: true } });
  if (teams.length === 0) return false;
  const viaTeam = await prisma.spaceRole.findFirst({
    where: {
      subjectType: "team",
      subjectId: { in: teams.map((t) => t.teamId) },
      space: { workspaceId, deletedAt: null },
    },
    select: { id: true },
  });
  return viaTeam !== null;
}

/** The space a content type belongs to (content types are addressed without it). */
export async function contentTypeSpaceId(
  prisma: PrismaClient,
  contentTypeId: string,
): Promise<string | null> {
  const ct = await prisma.spaceContentType.findFirst({
    where: { id: contentTypeId },
    select: { spaceId: true },
  });
  return ct?.spaceId ?? null;
}

export type SpaceSubresourceIds = {
  entryId?: string;
  commentId?: string;
  tagId?: string;
  linkId?: string;
  pinId?: string;
  roleId?: string;
};

/**
 * True when every id present actually belongs to `scope`'s space. Entries and
 * everything hanging off them are matched by the space's backing table; tags,
 * pins and roles by `spaceId`. Existence is NOT filtered on `deletedAt` — this
 * answers "does it belong here", and the handler keeps deciding what a deleted
 * row means.
 */
export async function subresourcesBelongToSpace(
  prisma: PrismaClient,
  scope: SpaceScope,
  ids: SpaceSubresourceIds,
): Promise<boolean> {
  const lookups: Array<Promise<{ id: string } | null>> = [];

  if (ids.entryId) {
    lookups.push(
      prisma.baseRecord.findFirst({
        where: { id: ids.entryId, tableId: scope.tableId },
        select: { id: true },
      }),
    );
  }
  if (ids.commentId) {
    lookups.push(
      prisma.spaceComment.findFirst({
        where: { id: ids.commentId, entry: { tableId: scope.tableId } },
        select: { id: true },
      }),
    );
  }
  if (ids.linkId) {
    lookups.push(
      prisma.spaceEntryLink.findFirst({
        // When the URL also names the entry, the link must hang off THAT entry.
        where: {
          id: ids.linkId,
          ...(ids.entryId ? { entryId: ids.entryId } : {}),
          entry: { tableId: scope.tableId },
        },
        select: { id: true },
      }),
    );
  }
  if (ids.tagId) {
    lookups.push(prisma.spaceTag.findFirst({ where: { id: ids.tagId, spaceId: scope.id }, select: { id: true } }));
  }
  if (ids.pinId) {
    lookups.push(prisma.spacePin.findFirst({ where: { id: ids.pinId, spaceId: scope.id }, select: { id: true } }));
  }
  if (ids.roleId) {
    lookups.push(prisma.spaceRole.findFirst({ where: { id: ids.roleId, spaceId: scope.id }, select: { id: true } }));
  }

  const rows = await Promise.all(lookups);
  return rows.every((row) => row !== null);
}
