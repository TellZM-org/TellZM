import type { Prisma, PrismaClient } from "@prisma/client";
import type { CreateWorkspaceInput, UpdateWorkspaceInput, WorkspaceInviteInput } from "@axon/shared-types";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { generateSlug } from "../lib/slugify.js";
import type { DetailedError, ServiceResult } from "../lib/service-result.js";
import { getOrCreatePersonalCompany } from "./company-defaults.service.js";
import { assertCanCreate } from "../edition/entitlements.js";
import {
  assertSeatChargeConfirmed,
  countSeatCapAdds,
  scheduleSeatSync,
} from "../edition/entitlements.js";
import type { SeatPreviewInput } from "../edition/ports.js";
import {
  isPendingInvite,
  issueInviteToken,
  normalizeInviteEmail,
} from "./invite.service.js";
import { endWorkspaceAccess } from "./access-cutoff.service.js";
import { canOpen, changeAccess, getProjectAccess, projectAccessChanged, type AccessLossRefusal } from "./project-access/index.js";
import { managesMembersOfAll } from "./project.service.js";
import { refuseStrongerPerson } from "./role-limits.js";
import { getVisiblePeople, seesPerson, withoutAddress } from "./visible-people.service.js";
import { notifyUserAccessChanged } from "./page/live/access-notify.js";
import { handleOwnerLeft, notifyOwnerLeft, type OwnerLeftNotice } from "./workflow/owner-left.service.js";
import { publishMemberJoined } from "./workflow/member-events.js";
import { assertWorkspaceInviteDeliverable } from "./workspace-invite-delivery.service.js";
import { INVITE_NEEDS_ADMIN } from "@axon/shared-types";

type WorkspaceServiceError = {
  error:
    | "NOT_FOUND"
    | "FORBIDDEN"
    | "CONFLICT"
    | "VALIDATION"
    | "ALREADY_ACTIVE"
    | "NOT_PENDING"
    | "SELF_ACTION"
    | "CANNOT_DEACTIVATE_OWNER"
    | "LAST_OWNER"
    | typeof INVITE_NEEDS_ADMIN;
  message: string;
};

export async function getWorkspaceCompanyId(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<string | null> {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { companyId: true },
  });
  return ws?.companyId ?? null;
}

/**
 * May these people take the seats they need? There must be room under the plan's seat cap, and a seat that is added to a
 * paid subscription must be confirmed with its cost (feature 078).
 */
export async function assertSeats(
  prisma: PrismaClient,
  workspaceId: string,
  input: SeatPreviewInput,
  actorUserId: string,
  confirmSeatCharge: boolean | undefined,
): Promise<{ ok: true } | { ok: false; error: DetailedError }> {
  const companyId = await getWorkspaceCompanyId(prisma, workspaceId);
  if (!companyId) {
    return { ok: true };
  }
  const adding = await countSeatCapAdds(prisma, companyId, input);
  if (adding > 0) {
    const gate = await assertCanCreate(prisma, { companyId }, "seat", { adding, actorUserId });
    if (!gate.ok) return gate;
  }
  return assertSeatChargeConfirmed(prisma, companyId, input, confirmSeatCharge);
}

export async function syncWorkspaceCompanySeats(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<void> {
  const companyId = await getWorkspaceCompanyId(prisma, workspaceId);
  if (companyId) {
    await scheduleSeatSync(companyId);
  }
}

/**
 * Seeds the built-in role set into a workspace and gives its creator the Owner
 * role. createWorkspace and the demo sandbox (spec 078 T214) both call this, so
 * a sandbox holds exactly the roles a new workspace holds. Run it inside the
 * transaction that creates the workspace and its OWNER membership.
 */
export async function seedBuiltInWorkspaceRoles(
  client: Pick<PrismaClient, "workspaceRole" | "workspaceMember">,
  workspaceId: string,
  ownerUserId: string,
): Promise<void> {
  const roleData = Object.values(BUILT_IN_ROLE_DEFAULTS).map((def) => ({
    workspaceId,
    name: def.name,
    description: def.description,
    isBuiltIn: true,
    capabilities: def.capabilities,
  }));
  await client.workspaceRole.createMany({ data: roleData });

  // Not an access check: this targets the OWNER membership created in the same
  // transaction for the user who is creating the workspace right now.
  const ownerRole = await client.workspaceRole.findUnique({
    where: { workspaceId_name: { workspaceId, name: "Owner" } },
  });
  if (ownerRole) {
    await client.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: ownerUserId } },
      data: { roleId: ownerRole.id },
    });
  }
}

export async function createWorkspace(
  prisma: PrismaClient,
  userId: string,
  data: CreateWorkspaceInput,
) {
  const slug = data.slug ?? generateSlug(data.name);
  const existing = await prisma.workspace.findFirst({ where: { slug } });
  if (existing) {
    return { error: "CONFLICT" as const, message: "Slug already taken" };
  }

  // Every workspace lives under a Company. When the caller names one (the
  // switcher's active company), honour it — but only after confirming they are
  // an active member, so a workspace can't be filed under a company the user
  // doesn't belong to. Omitted → default to the user's primary Company.
  let companyId: string;
  if (data.companyId) {
    const membership = await prisma.companyMember.findFirst({
      where: { companyId: data.companyId, userId, isActive: true },
      select: { companyId: true },
    });
    if (!membership) {
      return { error: "FORBIDDEN" as const, message: "You are not an active member of the selected company" };
    }
    companyId = data.companyId;
  } else {
    const own = await getOrCreatePersonalCompany(prisma, userId);
    if (own === null) return { error: "FORBIDDEN" as const, message: "This installation has not been set up yet" };
    companyId = own;
  }

  const gate = await assertCanCreate(prisma, { companyId }, "workspace", {
    actorUserId: userId,
  });
  if (!gate.ok) return gate.error;

  const workspace = await prisma.$transaction((tx) =>
    createWorkspaceInTransaction(tx, userId, {
      name: data.name,
      slug,
      companyId,
      logoUrl: data.logoUrl,
    }),
  );

  await scheduleSeatSync(companyId);

  return { data: workspace };
}

/** The records of a new workspace, for a caller that has checked everything and holds a transaction. */
export async function createWorkspaceInTransaction(
  tx: Prisma.TransactionClient,
  userId: string,
  data: { name: string; slug: string; companyId: string; logoUrl?: string | null },
) {
  const ws = await tx.workspace.create({
    data: {
      name: data.name,
      slug: data.slug,
      companyId: data.companyId,
      logoUrl: data.logoUrl,
      members: {
        create: { userId, role: "OWNER" },
      },
    },
  });

  // Seed a default team named after the workspace. The creator becomes
  // the team lead and first member. Fails silently if a name collision
  // happens (e.g. in the unlikely case of a race) — the workspace still
  // lives and the user can create teams manually.
  try {
    await tx.team.create({
      data: {
        workspaceId: ws.id,
        name: ws.name,
        description: `Default team for ${ws.name}`,
        leadId: userId,
        members: {
          create: { userId, role: "LEAD" },
        },
      },
    });
  } catch {
    // Non-fatal — workspace is still usable without the seeded team.
  }

  // Built-in roles, and the Owner role on the creator (shared with the demo
  // sandbox, spec 078 T214).
  await seedBuiltInWorkspaceRoles(tx, ws.id, userId);
  return ws;
}

export async function getWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
) {
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true },
  });
  if (!member) return null;

  // Exclude soft-deleted workspaces. Deleting sets deletedAt and the list
  // already filters on it, but this lookup did not — so a deleted workspace
  // stayed reachable by its direct URL and looked like it had not been deleted.
  // The restore flow does not go through here, so nothing depends on seeing
  // deleted rows from this path.
  return prisma.workspace.findFirst({ where: { id: workspaceId, deletedAt: null } });
}

export async function updateWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: UpdateWorkspaceInput,
) {
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true },
  });
  if (!member) return { error: "NOT_FOUND", message: "Workspace not found" };
  if (member.role !== "OWNER" && member.role !== "ADMIN") {
    return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };
  }

  if (data.slug) {
    const existing = await prisma.workspace.findFirst({ where: { slug: data.slug } });
    if (existing && existing.id !== workspaceId) {
      return { error: "CONFLICT" as const, message: "Slug already taken" };
    }
  }

  // H4 (hotfix 078): build the update from the allowed fields explicitly.
  // Never pass the raw input through — re-parenting a workspace happens only
  // through the workspace-move route's own checks.
  const updateData: {
    name?: string;
    slug?: string;
    logoUrl?: string;
    timezone?: string;
  } = {};
  if (data.name !== undefined) updateData.name = data.name;
  if (data.slug !== undefined) updateData.slug = data.slug;
  if (data.logoUrl !== undefined) updateData.logoUrl = data.logoUrl;
  if (data.timezone !== undefined) updateData.timezone = data.timezone;

  const workspace = await prisma.workspace.update({
    where: { id: workspaceId },
    data: updateData,
  });

  return { data: workspace };
}

export async function listUserWorkspaces(
  prisma: PrismaClient,
  userId: string,
) {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    include: { workspace: true },
  });
  // Sort personal workspace to the top
  return memberships
    .map((m) => m.workspace)
    .sort((a, b) => {
      if (a.isPersonal && !b.isPersonal) return -1;
      if (!a.isPersonal && b.isPersonal) return 1;
      return 0;
    });
}

export async function listMembers(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
) {
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true },
  });
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  const visible = await getVisiblePeople(prisma, userId, workspaceId);

  // Deliberately NOT filtered to isActive: true — this list feeds the
  // members settings page, which shows workspace-deactivated members (see
  // /workspaces/:id/members/:memberId/deactivate|reactivate below) with a
  // "deactivated" status so an admin can reactivate them. A blanket
  // isActive filter would hide that row and break the reactivate flow.
  // What must never show up here is a *globally archived* user (User.deletedAt
  // set by admin/user-archival.service.ts's archiveUser) — that person is
  // gone from every workspace for good, so we filter on the user relation
  // instead of the membership's isActive flag.
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId, user: { deletedAt: null } },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          avatarUrl: true,
          clerkId: true,
        },
      },
    },
    orderBy: { joinedAt: "asc" },
  });

  // Derive status: pending (invited, not accepted yet — a placeholder who has
  // never signed in, or an existing user who has not answered) / expired (a
  // pending invite past its date, until the daily sweep removes it) / active /
  // deactivated. An invited existing user is inactive until they accept, so
  // the invite check comes before the isActive check.
  const now = Date.now();
  const invitedTo = await invitedProjects(prisma, workspaceId, userId, members.flatMap((m) => m.inviteProjectIds));
  const withStatus = members.filter((m) => seesPerson(visible, m.userId)).map((m) => {
    const invited = m.deactivatedAt === null && isPendingInvite(m);
    const status: "pending" | "expired" | "active" | "deactivated" = invited
      ? m.inviteExpiresAt !== null && m.inviteExpiresAt.getTime() < now
        ? "expired"
        : "pending"
      : m.isActive
        ? "active"
        : "deactivated";
    // Drop clerkId (internal) and the invite token hash (no caller needs it).
    const { clerkId: _clerkId, ...userPublic } = m.user;
    const { inviteTokenHash: _inviteTokenHash, inviteProjectIds, ...memberPublic } = m;
    const user = withoutAddress(visible, visible.all || m.userId === userId ? userPublic : { ...userPublic, phone: null });
    return { ...memberPublic, user, status, ...(invited ? invitedTo(inviteProjectIds) : {}) };
  });

  return { data: withStatus };
}

/** The projects of open invitations, for one reader: those they can open with their names, and only the number of the others. */
async function invitedProjects(prisma: PrismaClient, workspaceId: string, readerId: string, projectIds: string[]) {
  const live =
    projectIds.length === 0
      ? []
      : await prisma.project.findMany({ where: { workspaceId, id: { in: projectIds }, deletedAt: null }, select: { id: true, name: true } });
  const access = live.length === 0 ? null : await getProjectAccess(prisma, readerId, workspaceId);
  return (ofInvitation: string[]) => {
    const chosen = live.filter(({ id }) => ofInvitation.includes(id));
    const open = chosen.filter(({ id }) => access !== null && canOpen(access, { projectId: id }));
    return { inviteProjects: open, inviteProjectsClosed: chosen.length - open.length };
  };
}

/**
 * A member removes themselves from a workspace.
 *
 * This existed only as a suggestion until now: the admin member-removal route
 * refuses self-removal with "You can't remove yourself — leave the workspace
 * instead", and there was no leave endpoint, service or button anywhere in the
 * product. This is that missing operation.
 *
 * Leaving deactivates the membership rather than deleting the row, matching
 * what an admin removing a member-by-deactivation does, so an admin can
 * reinstate someone who left by mistake without losing their role or history.
 * It writes `deactivatedAt` and never touches `archivedAt` — per the schema,
 * `archivedAt` belongs to user-level archival and must survive an
 * archive/un-archive round trip untouched.
 */
export async function leaveWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<{ ok: true }>> {
  const workspace = await prisma.workspace.findFirst({
    where: { id: workspaceId, deletedAt: null },
    select: { id: true, isPersonal: true },
  });
  if (!workspace) {
    return { error: "NOT_FOUND" as const, message: "Workspace not found" };
  }

  // A personal workspace has exactly one member by construction. Leaving it
  // would strand the user's own data behind a workspace nobody can open.
  if (workspace.isPersonal) {
    return {
      error: "PERSONAL_WORKSPACE",
      message: "You can't leave your personal workspace",
    };
  }

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true },
    select: { id: true, role: true },
  });
  if (!membership) {
    return {
      error: "NOT_MEMBER",
      message: "You're not an active member of this workspace",
    };
  }

  // Same guard the admin removal path applies: the last owner leaving would
  // leave the workspace with nobody able to administer it.
  if (membership.role === "OWNER") {
    const ownerCount = await prisma.workspaceMember.count({
      where: { workspaceId, role: "OWNER", isActive: true },
    });
    if (ownerCount <= 1) {
      return {
        error: "LAST_OWNER",
        message: "You're the last owner — transfer ownership before leaving",
      };
    }
  }

  // Feature 069 (T028) — reconciliation hook: a departing member's own
  // DataTableApi endpoints in this workspace lose their creator's table
  // access the instant this membership deactivates, so auto-disable them
  // rather than leaving a governance gap until someone notices. The read
  // path's `resolveEndpoint` also rechecks creator access at resolution time
  // (defence in depth) — this hook exists so the manager UI reflects
  // "disabled" promptly instead of only the read path silently 404ing.
  //
  // Both writes run in one transaction so the membership deactivation and
  // the endpoint-disable reconciliation commit atomically — matching the
  // archival/table-delete hooks elsewhere, and avoiding a window where the
  // membership is gone but a since-orphaned endpoint is still "active".
  // Feature 080 (T103) — the leaver's workflows pause and pass to the workspace owner in the same transaction.
  const ownerLeft = await prisma.$transaction(async (tx) => {
    await tx.workspaceMember.update({
      where: { id: membership.id },
      data: { isActive: false, deactivatedAt: new Date() },
    });
    await tx.dataTableApi.updateMany({
      where: { workspaceId, createdById: userId, status: "active" },
      data: { status: "disabled", disabledReason: "access_lost" },
    });
    return handleOwnerLeft(tx, { workspaceId, userId, reason: "left" });
  });

  void endWorkspaceAccess(userId, workspaceId);
  await projectAccessChanged({ workspaceId });
  await notifyOwnerLeft(prisma, ownerLeft);

  await syncWorkspaceCompanySeats(prisma, workspaceId);

  return { data: { ok: true } };
}

/**
 * Deactivates one member of a workspace (an admin removes them). The membership change and the hand-over of
 * the member's workflows (spec 080, T103) commit in one transaction. Returns the owner-left notices for the
 * caller to send after this returns.
 */
export async function deactivateWorkspaceMember(
  prisma: PrismaClient,
  input: { workspaceId: string; memberId: string; userId: string },
): Promise<OwnerLeftNotice[]> {
  const ownerLeft = await prisma.$transaction(async (tx) => {
    await tx.workspaceMember.update({
      where: { id: input.memberId },
      data: { isActive: false, deactivatedAt: new Date() },
    });
    return handleOwnerLeft(tx, { workspaceId: input.workspaceId, userId: input.userId, reason: "deactivated" });
  });
  void endWorkspaceAccess(input.userId, input.workspaceId);
  await projectAccessChanged({ workspaceId: input.workspaceId });
  return ownerLeft;
}

/**
 * What a membership brought with it goes too: projects, teams, roles held besides, permissions. Otherwise somebody who is
 * removed and later invited as a guest with one project would open all the old ones again (spec 086). A deactivated
 * member keeps everything and gets it back.
 */
async function forgetMember(tx: Prisma.TransactionClient, workspaceId: string, userId: string): Promise<void> {
  await tx.projectMember.deleteMany({ where: { userId, project: { workspaceId } } });
  await tx.teamMember.deleteMany({ where: { userId, team: { workspaceId } } });
  await tx.team.updateMany({ where: { workspaceId, leadId: userId }, data: { leadId: null } });
  await tx.workspaceRoleMember.deleteMany({ where: { workspaceId, userId } });
  await tx.permission.deleteMany({ where: { workspaceId, subjectType: "USER", subjectId: userId } });
}

/**
 * Removes one member of a workspace outright (an admin's DELETE, spec 080 T103 fix round 29a). The membership row
 * goes and the member's workflows are handed on in the same transaction. Returns the owner-left notices for the
 * caller to send after this returns.
 */
export async function removeWorkspaceMember(
  prisma: PrismaClient,
  input: { workspaceId: string; memberId: string; userId: string },
): Promise<OwnerLeftNotice[]> {
  const ownerLeft = await prisma.$transaction(async (tx) => {
    await tx.workspaceMember.delete({ where: { id: input.memberId } });
    await forgetMember(tx, input.workspaceId, input.userId);
    return handleOwnerLeft(tx, { workspaceId: input.workspaceId, userId: input.userId, reason: "deactivated" });
  });
  void endWorkspaceAccess(input.userId, input.workspaceId);
  await projectAccessChanged({ workspaceId: input.workspaceId });
  return ownerLeft;
}

/**
 * Transfer workspace ownership (spec 078 phase 8, research R35).
 *
 * The current OWNER hands the workspace to an ACTIVE, accepted member:
 * in ONE transaction the target becomes OWNER (role and the built-in
 * "Owner" WorkspaceRole both) and the former owner becomes ADMIN (role
 * and the built-in "Admin" role both). Audited to PermissionAuditLog the
 * same way member role changes are audited (role.service.logRoleAudit).
 *
 * A pending invitee (invite.service.isPendingInvite — token hash set, or a
 * placeholder who has never signed in) is never a valid target, and neither
 * is a deactivated member or a globally archived user.
 */
export async function transferWorkspaceOwnership(
  prisma: PrismaClient,
  workspaceId: string,
  actorUserId: string,
  targetUserId: string,
  confirmed?: string,
): Promise<ServiceResult<{ ok: true }> | AccessLossRefusal> {
  const workspace = await prisma.workspace.findFirst({
    where: { id: workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!workspace) {
    return { error: "NOT_FOUND" as const, message: "Workspace not found" };
  }

  // Owner-only. Someone who is not a member at all gets the same refusal as
  // a signed-in non-owner (same shape the DELETE route answers with), so the
  // existence of a workspace is not probed through this endpoint either way.
  const actor = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: actorUserId } },
  });
  if (!actor || !actor.isActive || actor.role !== "OWNER") {
    return {
      error: "FORBIDDEN" as const,
      message: "Only the workspace owner can transfer ownership",
    };
  }

  if (targetUserId === actorUserId) {
    return {
      error: "SELF_ACTION" as const,
      message: "You already own this workspace",
    };
  }

  const target = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
    include: { user: { select: { clerkId: true, deletedAt: true } } },
  });
  if (!target || target.user.deletedAt !== null) {
    return {
      error: "NOT_FOUND" as const,
      message: "That person is not a member of this workspace",
    };
  }
  if (!target.isActive) {
    return {
      error: "CONFLICT" as const,
      message: "That member is deactivated — reactivate them first",
    };
  }
  if (isPendingInvite(target)) {
    return {
      error: "CONFLICT" as const,
      message: "This person has not accepted the invite yet.",
    };
  }

  try {
    // The former owner becomes an admin, and the role Admin can show fewer projects.
    const saved = await changeAccess(prisma, { workspaceId, actorId: actorUserId, confirmed }, async (tx) => {
      // Built-in roles are seeded at workspace creation; very old workspaces may
      // lack them, in which case the enum role still moves and roleId is left
      // untouched (same tolerance the invite path applies).
      const ownerRole = await tx.workspaceRole.findUnique({
        where: { workspaceId_name: { workspaceId, name: "Owner" } },
        select: { id: true },
      });
      const adminRole = await tx.workspaceRole.findUnique({
        where: { workspaceId_name: { workspaceId, name: "Admin" } },
        select: { id: true },
      });

      // The checks above ran outside the transaction, so both rows are changed
      // only if they are still what was checked. The former owner goes first:
      // a second transfer racing this one waits on that row, then finds the
      // role gone and changes nothing — one workspace never ends with two owners.
      const demoted = await tx.workspaceMember.updateMany({
        where: { id: actor.id, role: "OWNER", isActive: true },
        data: { role: "ADMIN", ...(adminRole ? { roleId: adminRole.id } : {}) },
      });
      if (demoted.count !== 1) throw new TransferRaced();
      const promoted = await tx.workspaceMember.updateMany({
        where: { id: target.id, isActive: true, inviteTokenHash: null },
        data: { role: "OWNER", ...(ownerRole ? { roleId: ownerRole.id } : {}) },
      });
      if (promoted.count !== 1) throw new TransferRaced();

      // Same audit trail member role changes write (role.service.logRoleAudit).
      await tx.permissionAuditLog.create({
        data: {
          workspaceId,
          actorId: actorUserId,
          action: "ROLE_CHANGE",
          subjectType: "USER",
          subjectId: actorUserId,
          resourceType: "WORKSPACE",
          resourceId: workspaceId,
          roleAction: "ownership_transferred",
          roleId: ownerRole?.id,
          targetType: "member",
          targetId: target.id,
          before: { userId: targetUserId, role: target.role },
          after: {
            userId: targetUserId,
            role: "OWNER",
            previousOwnerUserId: actorUserId,
            previousOwnerRole: "ADMIN",
          },
        },
      });
    });
    if ("error" in saved) return saved;
  } catch (e) {
    if (e instanceof TransferRaced) {
      return {
        error: "CONFLICT" as const,
        message: "Ownership changed while this was being done. Reload and try again.",
      };
    }
    throw e;
  }

  // Both roles changed: the live page rooms re-check both users at once.
  notifyUserAccessChanged(actorUserId);
  notifyUserAccessChanged(targetUserId);

  return { data: { ok: true } };
}

/** Thrown inside the transfer transaction to roll it back when a row is no
 *  longer what the checks before the transaction saw. */
class TransferRaced extends Error {}

export async function inviteWorkspaceMember(
  prisma: PrismaClient,
  workspaceId: string,
  data: WorkspaceInviteInput,
  actorUserId: string,
): Promise<
  | {
      data: {
        member: Omit<Awaited<ReturnType<typeof prisma.workspaceMember.create>>, "inviteTokenHash" | "inviteProjectIds"> & {
          user: { id: string; name: string | null; email: string; avatarUrl: string | null };
        };
        /** The invite token — for the EMAIL LINK ONLY, never an API response. */
        token: string;
      };
    }
  | WorkspaceServiceError
  | DetailedError
> {
  // Every email write and lookup is normalised (spec 078 T142, research R34).
  const email = normalizeInviteEmail(data.email);
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { isPersonal: true, companyId: true },
  });
  if (!ws) {
    return { error: "NOT_FOUND", message: "Workspace not found" };
  }
  if (ws.isPersonal) {
    return { error: "FORBIDDEN", message: "Cannot add members to personal workspace" };
  }

  // Insensitive on purpose: rows written before normalisation may be
  // mixed-case, and a case-differing "new" user would die on the unique
  // email mid-transaction.
  const targetUser = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
  });
  if (targetUser && targetUser.deletedAt !== null) {
    return { error: "FORBIDDEN", message: "Cannot invite an archived user" };
  }

  if (targetUser) {
    const existingMember = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUser.id } },
    });
    if (existingMember) {
      return { error: "CONFLICT", message: "User is already a member of this workspace" };
    }
  }
  // Somebody whose earlier invitation expired can still be in a team here.
  const tooWide = await refuseStrongerPerson(
    prisma,
    { workspaceId, actorId: actorUserId },
    { role: data.role, roleId: null, userId: targetUser?.id ?? null },
  );
  if (tooWide) return tooWide;

  const delivery = await assertWorkspaceInviteDeliverable(prisma, {
    workspaceId,
    inviterUserId: actorUserId,
    invitee: targetUser ? { clerkId: targetUser.clerkId } : null,
  });
  if (delivery) {
    return delivery;
  }

  // The projects a guest will see (spec 086). One that the inviter may not give away answers like a missing one.
  const projectIds = [...new Set(data.projectIds ?? [])];
  if (!(await managesMembersOfAll(prisma, workspaceId, projectIds, actorUserId))) {
    return { error: "NOT_FOUND", message: "Project not found" };
  }

  const seatInput: SeatPreviewInput = { addEmails: [email], asGuest: data.role === "GUEST" };
  const seats = await assertSeats(prisma, workspaceId, seatInput, actorUserId, data.confirmSeatCharge);
  if (!seats.ok) {
    return seats.error;
  }

  // Serialise the seat-cap re-check and the create on the Company row: two
  // simultaneous invites for the last free seat must not both pass the gate
  // above. The second one re-reads occupancy after the first committed and
  // gets the seat-limit refusal. The company invite does the same.
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${ws.companyId} FOR UPDATE`;
    const reAdding = await countSeatCapAdds(tx, ws.companyId, seatInput);
    if (reAdding > 0) {
      const gate = await assertCanCreate(tx, { companyId: ws.companyId }, "seat", {
        adding: reAdding,
        actorUserId,
      });
      if (!gate.ok) return { kind: "blocked" as const, error: gate.error };
    }

    const invitee =
      targetUser ??
      (await tx.user.create({
        data: {
          email,
          clerkId: `placeholder_${email}`,
        },
      }));

    // Spec 078 phase 8: EVERY invite carries a token + 14-day expiry. A
    // placeholder keeps its historical isActive: true (seat counting reads
    // pending state from the placeholder clerkId); an existing user waits
    // INACTIVE until they accept — nobody is added to a workspace without
    // being asked.
    const isPlaceholder = invitee.clerkId.startsWith("placeholder_");
    const issued = issueInviteToken();
    const builtInRole = await tx.workspaceRole.findUnique({
      where: { workspaceId_name: { workspaceId, name: BUILT_IN_ROLE_DEFAULTS[data.role].name }, isBuiltIn: true },
      select: { id: true },
    });
    const created = await tx.workspaceMember.create({
      data: {
        workspaceId,
        userId: invitee.id,
        role: data.role,
        roleId: builtInRole?.id,
        isActive: isPlaceholder,
        invitedAt: new Date(),
        inviteTokenHash: issued.tokenHash,
        inviteExpiresAt: issued.expiresAt,
        inviteProjectIds: projectIds,
      },
      include: {
        user: { select: { id: true, name: true, email: true, avatarUrl: true } },
      },
    });
    return { kind: "created" as const, member: created, token: issued.token };
  });
  if (outcome.kind === "blocked") {
    return outcome.error;
  }
  // The hash and the ids of the projects stay in the database: no caller of this function needs them.
  const { inviteTokenHash: _inviteTokenHash, inviteProjectIds: _inviteProjectIds, ...member } = outcome.member;

  await syncWorkspaceCompanySeats(prisma, workspaceId);

  return { data: { member, token: outcome.token } };
}

export async function reactivateWorkspaceMember(
  prisma: PrismaClient,
  workspaceId: string,
  memberId: string,
  actorUserId: string,
  confirmSeatCharge?: boolean,
): Promise<ServiceResult<{ ok: true; alreadyInState?: true }> | DetailedError> {
  const member = await prisma.workspaceMember.findFirst({
    where: { id: memberId, workspaceId },
    select: {
      id: true,
      isActive: true,
      role: true,
      roleId: true,
      userId: true,
      deactivatedAt: true,
      inviteTokenHash: true,
      user: { select: { clerkId: true } },
    },
  });
  if (!member) {
    return { error: "NOT_FOUND", message: "Member not found" };
  }
  if (member.isActive) {
    return { data: { ok: true, alreadyInState: true } };
  }
  // An invited person who has not answered is inactive too, but that is not a
  // deactivation an admin can undo: only the invitee accepts an invite
  // (feature 078, T142).
  if (member.deactivatedAt === null && isPendingInvite(member)) {
    return {
      error: "CONFLICT",
      message: "This person has not accepted the invite yet. Resend the invite instead.",
    };
  }

  const tooWide = await refuseStrongerPerson(prisma, { workspaceId, actorId: actorUserId }, member);
  if (tooWide) return tooWide;

  const companyId = await getWorkspaceCompanyId(prisma, workspaceId);
  const reactivationSeatInput: SeatPreviewInput = { addUserIds: [member.userId], asGuest: member.role === "GUEST" };

  // Reactivating a member adds a billable seat too (feature 078 T229): the same
  // gate the two invite paths use.
  const seats = await assertSeats(prisma, workspaceId, reactivationSeatInput, actorUserId, confirmSeatCharge);
  if (!seats.ok) {
    return seats.error;
  }

  // Serialise the cap re-check and the update on the Company row (T082/T229):
  // two simultaneous seat-adding mutations for the last free seat must not
  // both pass. A workspace with no company (personal) has nothing to
  // serialise against.
  try {
    await prisma.$transaction(async (tx) => {
      if (companyId) {
        await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${companyId} FOR UPDATE`;
        const reAdding = await countSeatCapAdds(tx, companyId, reactivationSeatInput);
        if (reAdding > 0) {
          const gate = await assertCanCreate(tx, { companyId }, "seat", {
            adding: reAdding,
            actorUserId,
          });
          if (!gate.ok) throw new SeatGateRaced(gate.error);
          const reCharge = await assertSeatChargeConfirmed(
            tx,
            companyId,
            reactivationSeatInput,
            confirmSeatCharge,
          );
          if (!reCharge.ok) throw new SeatGateRaced(reCharge.error);
        }
      }
      await tx.workspaceMember.update({
        where: { id: memberId },
        data: { isActive: true, deactivatedAt: null },
      });
    });
  } catch (e) {
    if (e instanceof SeatGateRaced) return e.error;
    throw e;
  }

  await projectAccessChanged({ workspaceId });

  // Spec 080 (T116, M7): a reactivated member is an active member again, so it is a join. Published after the
  // transaction above has committed. The actor is the admin who reactivated them.
  await publishMemberJoined(prisma, [
    { memberId, workspaceId, userId: member.userId, actorId: actorUserId },
  ]);

  await syncWorkspaceCompanySeats(prisma, workspaceId);

  return { data: { ok: true } };
}

/** Thrown inside the reactivation transaction when the locked re-check
 *  refuses — the transaction rolls back and the refusal is returned. */
class SeatGateRaced extends Error {
  constructor(readonly error: DetailedError) {
    super(error.message);
  }
}
