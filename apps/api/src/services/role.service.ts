import type { MemberRole, Prisma, PrismaClient, WorkspaceRole } from "@prisma/client";
import { scheduleSeatSync } from "../edition/entitlements.js";
import { BUILT_IN_ROLE_DEFAULTS, normalizeCapabilities, type CapabilityValue, type CreateRoleInput, type UpdateRoleInput } from "@axon/shared-types";
import { hasFullRights, isAdministrator } from "./administrators.js";
import { getEffectiveCapabilities } from "./permission-resolver.service.js";
import { isOwnerRole, refuseRoleChange, refuseStrongerPerson, refuseStrongerRole, isWorkspaceOwner, reachOfRoles } from "./role-limits.js";
import type { WorkspaceResolver } from "../lib/workspace-guard.js";
import { notifyUserAccessChanged } from "./page/live/access-notify.js";
import { assertSeats } from "./workspace.service.js";
import {
  canOpen,
  changeAccess,
  getProjectAccess,
  projectAccessChanged,
  projectWhere,
  workspacesReachedByRole,
  type ClosedByChange,
  type ProjectAccess,
} from "./project-access/index.js";
import { getVisiblePeople, withoutAddress } from "./visible-people.service.js";

const MAX_ROLES_PER_WORKSPACE = 50;

export async function logRoleAudit(
  prisma: Pick<PrismaClient, "permissionAuditLog">,
  workspaceId: string,
  actorId: string,
  action: string,
  opts: {
    roleId?: string;
    targetType?: string;
    targetId?: string;
    before?: Prisma.InputJsonObject | null;
    after?: Prisma.InputJsonObject | null;
    /** How many people lost projects by it, and how many projects (spec 086 FR-014). */
    closed?: ClosedByChange;
  },
) {
  const closed = opts.closed !== undefined && opts.closed.people > 0 ? { closed: opts.closed } : {};
  const after = opts.after == null && opts.closed === undefined ? undefined : { ...opts.after, ...closed };
  await prisma.permissionAuditLog.create({
    data: {
      workspaceId,
      actorId,
      action: "ROLE_CHANGE",
      subjectType: "USER",
      subjectId: actorId,
      resourceType: "WORKSPACE",
      roleAction: action,
      roleId: opts.roleId,
      targetType: opts.targetType,
      targetId: opts.targetId,
      before: opts.before ?? undefined,
      after,
    },
  });
}

/** A role always says which projects it shows. Left out means none, as the editor shows it (spec 086). */
function storedCapabilities(capabilities: CreateRoleInput["capabilities"]): Prisma.InputJsonObject {
  return { view_projects: "none", ...normalizeCapabilities(capabilities) };
}

/** A stored role as the editor shows it: "own"/"team" of a whole-workspace view right reads "workspace". */
function shownCapabilities(stored: unknown): unknown {
  return stored && typeof stored === "object" && !Array.isArray(stored)
    ? normalizeCapabilities(stored as Record<string, never>)
    : stored;
}

export async function listRoles(
  prisma: PrismaClient,
  workspaceId: string,
  viewerId: string,
) {
  const roles = await prisma.workspaceRole.findMany({
    where: { workspaceId },
    include: {
      _count: {
        select: {
          members: true,
          teams: true,
        },
      },
    },
    orderBy: [{ isBuiltIn: "desc" }, { name: "asc" }],
  });

  const reach = await reachOfRoles(prisma, { workspaceId, actorId: viewerId }, roles);
  const data = roles.map((r, index) => ({
    id: r.id,
    workspaceId: r.workspaceId,
    name: r.name,
    description: r.description,
    isBuiltIn: r.isBuiltIn,
    capabilities: shownCapabilities(r.capabilities),
    memberCount: r._count.members,
    teamCount: r._count.teams,
    ...reach[index],
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));

  return { data };
}

export async function getRole(
  prisma: PrismaClient,
  roleId: string,
  workspaceId: string,
) {
  const role = await prisma.workspaceRole.findUnique({
    where: { id: roleId },
    include: {
      _count: {
        select: {
          members: true,
          teams: true,
        },
      },
    },
  });

  if (!role || role.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Role not found" };
  }

  return {
    data: {
      id: role.id,
      workspaceId: role.workspaceId,
      name: role.name,
      description: role.description,
      isBuiltIn: role.isBuiltIn,
      capabilities: shownCapabilities(role.capabilities),
      memberCount: role._count.members,
      teamCount: role._count.teams,
      createdAt: role.createdAt,
      updatedAt: role.updatedAt,
    },
  };
}

export async function createRole(
  prisma: PrismaClient,
  workspaceId: string,
  data: CreateRoleInput,
  actorId: string,
) {
  // Check max roles limit
  const count = await prisma.workspaceRole.count({ where: { workspaceId } });
  if (count >= MAX_ROLES_PER_WORKSPACE) {
    return { error: "LIMIT_REACHED" as const, message: `Maximum of ${MAX_ROLES_PER_WORKSPACE} roles per workspace` };
  }

  // Check name uniqueness within workspace
  const existing = await prisma.workspaceRole.findUnique({
    where: { workspaceId_name: { workspaceId, name: data.name } },
  });
  if (existing) {
    return { error: "CONFLICT" as const, message: "A role with this name already exists" };
  }

  const capabilities = storedCapabilities(data.capabilities);
  const tooWide = await refuseStrongerRole(prisma, { workspaceId, actorId }, [{ name: data.name, isBuiltIn: false, capabilities }]);
  if (tooWide) return tooWide;

  const role = await prisma.workspaceRole.create({
    data: {
      workspaceId,
      name: data.name,
      description: data.description,
      isBuiltIn: false,
      capabilities,
    },
  });

  await logRoleAudit(prisma, workspaceId, actorId, "role_created", {
    roleId: role.id,
    after: capabilities,
  });

  return { data: role };
}

export async function updateRole(
  prisma: PrismaClient,
  roleId: string,
  workspaceId: string,
  data: UpdateRoleInput,
  actorId: string,
  confirmed?: string,
) {
  const role = await prisma.workspaceRole.findUnique({ where: { id: roleId } });
  if (!role || role.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Role not found" };
  }

  // Block editing the Owner built-in role
  if (isOwnerRole(role)) {
    return { error: "FORBIDDEN" as const, message: "Cannot modify the Owner role" };
  }

  if (data.name && data.name !== role.name) {
    // An invitation and the type of a membership find these roles by their name.
    if (role.isBuiltIn) {
      return { error: "FORBIDDEN" as const, message: "The name of a built-in role cannot be changed. Create a role of your own instead." };
    }
    const existing = await prisma.workspaceRole.findUnique({
      where: { workspaceId_name: { workspaceId, name: data.name } },
    });
    if (existing) {
      return { error: "CONFLICT" as const, message: "A role with this name already exists" };
    }
    // Processes find people by the name of a role, and a new role could take the old name.
    const tooWide = await refuseStrongerRole(prisma, { workspaceId, actorId }, [role]);
    if (tooWide) return tooWide;
  }

  const capabilities = data.capabilities === undefined ? undefined : storedCapabilities(data.capabilities);
  const refused = data.capabilities && (await refuseRoleChange(prisma, { workspaceId, actorId }, role, capabilities));
  if (refused) return refused;
  const saved = await changeAccess(prisma, { workspaceId, actorId, confirmed }, (tx) =>
    tx.workspaceRole.update({
      where: { id: roleId },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description }),
        ...(capabilities !== undefined && { capabilities }),
      },
    }),
  );
  if ("error" in saved) return saved;

  await logRoleAudit(prisma, workspaceId, actorId, "role_updated", {
    roleId,
    before: role.capabilities as Prisma.InputJsonObject | null,
    after: capabilities ?? null,
    closed: saved.closed,
  });

  return { data: saved.value };
}

export async function deleteRole(
  prisma: PrismaClient,
  roleId: string,
  workspaceId: string,
  actorId: string,
  confirmed?: string,
) {
  const role = await prisma.workspaceRole.findUnique({ where: { id: roleId } });
  if (!role || role.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Role not found" };
  }

  if (role.isBuiltIn) {
    return { error: "FORBIDDEN" as const, message: "Cannot delete a built-in role" };
  }

  // Find the "Member" built-in role to reassign orphaned members/teams. A guest stays a guest.
  const [memberRole, guestRole] = await Promise.all(
    [BUILT_IN_ROLE_DEFAULTS.MEMBER.name, BUILT_IN_ROLE_DEFAULTS.GUEST.name].map((name) =>
      prisma.workspaceRole.findUnique({ where: { workspaceId_name: { workspaceId, name } } }),
    ),
  );
  if (!memberRole) {
    return { error: "INTERNAL" as const, message: "Built-in Member role not found" };
  }

  // It takes this role from people and gives them Member, which can be the wider one.
  const refused = await refuseStrongerRole(prisma, { workspaceId, actorId }, [role, memberRole]);
  if (refused) return refused;

  // People of an agency who hold the role work with it at the clients.
  const alsoIn = await workspacesReachedByRole(prisma, roleId);
  const saved = await changeAccess(prisma, { workspaceId, actorId, confirmed, alsoIn }, async (tx) => {
    if (guestRole) await tx.workspaceMember.updateMany({ where: { roleId, role: "GUEST" }, data: { roleId: guestRole.id } });
    await tx.workspaceMember.updateMany({ where: { roleId, role: "OWNER" }, data: { roleId: memberRole.id } });
    await tx.workspaceMember.updateMany({ where: { roleId }, data: { roleId: memberRole.id, role: "MEMBER" } });
    await tx.team.updateMany({ where: { roleId }, data: { roleId: memberRole.id } });
    await tx.workspaceRole.delete({ where: { id: roleId } });
  });
  if ("error" in saved) return saved;

  await logRoleAudit(prisma, workspaceId, actorId, "role_deleted", {
    roleId,
    before: role.capabilities as Prisma.InputJsonObject | null,
    closed: saved.closed,
  });

  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { companyId: true },
  });
  if (ws?.companyId) {
    await scheduleSeatSync(ws.companyId);
  }

  return { data: { deleted: true } };
}

/**
 * The type follows the role: the built-in role Guest makes a guest (spec 086 R12), the built-in role Admin an admin, and
 * every other role a member (spec 088). An owner stays the owner with every role.
 */
function typeWithRole(current: MemberRole, role: WorkspaceRole): MemberRole {
  if (current === "OWNER") return current;
  if (role.isBuiltIn && role.name === BUILT_IN_ROLE_DEFAULTS.GUEST.name) return "GUEST";
  return role.isBuiltIn && role.name === BUILT_IN_ROLE_DEFAULTS.ADMIN.name ? "ADMIN" : "MEMBER";
}

type AssignRoleToMember = [
  prisma: PrismaClient,
  memberId: string,
  roleId: string,
  workspaceId: string,
  actorId: string,
  confirmed?: { confirmAccessLoss?: string; confirmSeatCharge?: boolean },
];

export async function assignRoleToMember(...args: AssignRoleToMember) {
  // Somebody else changed the person in between, or the same choice was sent twice: everything is asked again.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await assignRoleOnce(...args);
    if (result !== null) return result;
  }
  return { error: "CONFLICT" as const, message: "This person's role is being changed by somebody else. Reload the page and try again." };
}

async function assignRoleOnce(...[prisma, memberId, roleId, workspaceId, actorId, confirmed = {}]: AssignRoleToMember) {
  // Verify the role belongs to this workspace
  const role = await prisma.workspaceRole.findUnique({ where: { id: roleId } });
  if (!role || role.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Role not found" };
  }

  // Verify the member belongs to this workspace
  const member = await prisma.workspaceMember.findUnique({ where: { id: memberId } });
  if (!member || member.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Member not found" };
  }
  const actor = { workspaceId, actorId };
  if (member.role === "OWNER" ? !isOwnerRole(role) : isOwnerRole(role)) {
    return { error: "FORBIDDEN" as const, message: "The role Owner changes only when the ownership is transferred." };
  }
  // Both ways: a role with more rights than one's own is neither given nor taken away.
  const tooWide = (await refuseStrongerPerson(prisma, actor, { role: member.role, roleId: member.roleId, userId: null })) ?? (await refuseStrongerRole(prisma, actor, [role]));
  if (tooWide) return tooWide;

  const type = typeWithRole(member.role, role);
  // A guest who becomes a member or an admin takes a seat. Somebody deactivated is asked about when they come back.
  if (member.role === "GUEST" && type !== "GUEST" && (member.isActive || member.inviteTokenHash !== null)) {
    const seat = await assertSeats(prisma, workspaceId, { addUserIds: [member.userId] }, actorId, confirmed.confirmSeatCharge);
    if (!seat.ok) return seat.error;
  }

  const saved = await changeAccess(prisma, { workspaceId, actorId, confirmed: confirmed.confirmAccessLoss }, async (tx) => {
    // Only what was checked above: somebody who became the owner in the meantime stays the owner.
    const { count } = await tx.workspaceMember.updateMany({
      where: { id: memberId, role: member.role, roleId: member.roleId },
      data: { roleId, role: type },
    });
    return count === 0 ? null : tx.workspaceMember.findUniqueOrThrow({ where: { id: memberId } });
  });
  if ("error" in saved) return saved;
  if (saved.value === null) return null;

  notifyUserAccessChanged(member.userId);

  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { companyId: true },
  });
  if (ws?.companyId) {
    await scheduleSeatSync(ws.companyId);
  }

  await logRoleAudit(prisma, workspaceId, actorId, "role_assigned_to_member", {
    roleId,
    targetType: "member",
    targetId: memberId,
    before: { roleId: member.roleId, type: member.role },
    after: { roleId, type },
    closed: saved.closed,
  });

  // The hash and the projects of an open invitation stay in the database.
  const { inviteTokenHash: _inviteTokenHash, inviteProjectIds: _inviteProjectIds, ...data } = saved.value;
  return { data };
}

export async function assignRoleToTeam(
  prisma: PrismaClient,
  teamId: string,
  roleId: string | null,
  workspaceId: string,
  actorId: string,
  confirmed?: string,
) {
  const team = await prisma.team.findUnique({ where: { id: teamId } });
  if (!team || team.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Team not found" };
  }

  const role = roleId === null ? null : await prisma.workspaceRole.findUnique({ where: { id: roleId } });
  if (roleId !== null && (!role || role.workspaceId !== workspaceId)) {
    return { error: "NOT_FOUND" as const, message: "Role not found" };
  }
  if (role && isOwnerRole(role)) {
    return { error: "FORBIDDEN" as const, message: "A team cannot have the role Owner. Transfer the ownership to a person instead." };
  }
  const present = team.roleId === null ? null : await prisma.workspaceRole.findUnique({ where: { id: team.roleId } });
  const tooWide = await refuseStrongerRole(prisma, { workspaceId, actorId }, [role, present]);
  if (tooWide) return tooWide;

  const saved = await changeAccess(prisma, { workspaceId, actorId, confirmed }, (tx) =>
    tx.team.update({ where: { id: teamId }, data: { roleId } }),
  );
  if ("error" in saved) return saved;

  await logRoleAudit(prisma, workspaceId, actorId, "role_assigned_to_team", {
    roleId: roleId ?? undefined,
    targetType: "team",
    targetId: teamId,
    before: { roleId: team.roleId },
    after: { roleId },
    closed: saved.closed,
  });

  return { data: saved.value };
}

/** A role that somebody holds besides their own one: processes find people by it, and an agency's people work with it at clients. */
export async function addPersonToRole(
  prisma: PrismaClient,
  workspaceId: string,
  roleName: string,
  userId: string,
  actorId: string,
) {
  const role = await prisma.workspaceRole.findUnique({ where: { workspaceId_name: { workspaceId, name: roleName } } });
  if (!role) return { error: "NOT_FOUND" as const, message: `Role '${roleName}' not found` };
  if (isOwnerRole(role)) {
    return { error: "FORBIDDEN" as const, message: "The role Owner changes only when the ownership is transferred." };
  }
  const tooWide = await refuseStrongerRole(prisma, { workspaceId, actorId }, [role]);
  if (tooWide) return tooWide;
  // At a client the role can stand for more than it gives here.
  const reached = await workspacesReachedByRole(prisma, role.id);
  if (reached.length > 0 && !(await isWorkspaceOwner(prisma, { workspaceId, actorId }))) {
    return { error: "FORBIDDEN" as const, message: "This role gives access to other companies. Only an owner can add people to it." };
  }
  await prisma.workspaceRoleMember.upsert({
    where: { roleId_userId: { roleId: role.id, userId } },
    update: {},
    create: { workspaceId, roleId: role.id, userId },
  });
  await logRoleAudit(prisma, workspaceId, actorId, "role_person_added", {
    roleId: role.id,
    targetType: "user",
    targetId: userId,
  });
  for (const id of reached) await projectAccessChanged({ workspaceId: id, rights: true });
  notifyUserAccessChanged(userId);
  return { data: { roleName: role.name } };
}

export async function removePersonFromRole(
  prisma: PrismaClient,
  workspaceId: string,
  roleName: string,
  userId: string,
  actorId: string,
  confirmed?: string,
) {
  const role = await prisma.workspaceRole.findUnique({ where: { workspaceId_name: { workspaceId, name: roleName } } });
  if (!role) return { error: "NOT_FOUND" as const, message: `Role '${roleName}' not found` };
  const tooWide = await refuseStrongerRole(prisma, { workspaceId, actorId }, [role]);
  if (tooWide) return tooWide;
  const alsoIn = await workspacesReachedByRole(prisma, role.id);
  const saved = await changeAccess(prisma, { workspaceId, actorId, confirmed, alsoIn }, (tx) =>
    tx.workspaceRoleMember.deleteMany({ where: { roleId: role.id, userId } }),
  );
  if ("error" in saved) return saved;
  await logRoleAudit(prisma, workspaceId, actorId, "role_person_removed", {
    roleId: role.id,
    targetType: "user",
    targetId: userId,
    closed: saved.closed,
  });
  notifyUserAccessChanged(userId);
  return { data: { roleName: role.name } };
}

/**
 * Whom and which projects "own" and "team" mean, so that a screen gives the answer of the server (spec 088): teammates, and
 * the open projects that the person or a teammate owns. Nothing is read for a role whose rights reach everything.
 */
async function reachOf(prisma: PrismaClient, userId: string, workspaceId: string, access: ProjectAccess, rights: Record<string, CapabilityValue>) {
  const reaches = Object.values(rights);
  const teammateIds = !reaches.includes("team")
    ? []
    : (
        await prisma.workspaceMember.findMany({
          where: {
            workspaceId,
            isActive: true,
            userId: { not: userId },
            user: { deletedAt: null, teamMemberships: { some: { team: { workspaceId, members: { some: { userId } } } } } },
          },
          select: { userId: true },
        })
      ).map((member) => member.userId);
  const limited = (["edit_projects", "delete_projects", "manage_sections"] as const).some((right) => rights[right] === "own" || rights[right] === "team");
  if (!limited) return { teammateIds, myProjectIds: [], teamProjectIds: [] };
  const owned = await prisma.projectMember.findMany({
    where: { role: "OWNER", userId: { in: [userId, ...teammateIds] }, project: projectWhere(access) },
    select: { userId: true, projectId: true },
  });
  const mine = new Set(owned.filter((row) => row.userId === userId).map((row) => row.projectId));
  return {
    teammateIds,
    myProjectIds: [...mine],
    teamProjectIds: [...new Set(owned.map((row) => row.projectId))].filter((id) => !mine.has(id)),
  };
}

export async function getMyCapabilities(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
) {
  const [result, access, administrator, fullRights] = await Promise.all([
    getEffectiveCapabilities(prisma, userId, workspaceId),
    getProjectAccess(prisma, userId, workspaceId),
    isAdministrator(prisma, { workspaceId, userId }),
    hasFullRights(prisma, { workspaceId, userId }),
  ]);
  // For the texts on empty screens (spec 086): is there a project this person can open?
  const open = await prisma.project.findFirst({ where: projectWhere(access), select: { id: true } });
  return { data: { ...result, hasOpenProjects: open !== null, administrator, fullRights, ...(await reachOf(prisma, userId, workspaceId, access, result.capabilities)) } };
}

/** An entry about a project that the reader cannot open stays, without its id and values (spec 086). */
export async function getPermissionAuditLog(
  prisma: PrismaClient,
  workspaceId: string,
  readerId: string,
  filters: {
    actorId?: string;
    action?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  },
) {
  const where: Record<string, unknown> = { workspaceId };

  if (filters.actorId) {
    where.actorId = filters.actorId;
  }
  if (filters.action) {
    where.roleAction = filters.action;
  }
  if (filters.from || filters.to) {
    const createdAt: Record<string, Date> = {};
    if (filters.from) createdAt.gte = new Date(filters.from);
    if (filters.to) createdAt.lte = new Date(filters.to);
    where.createdAt = createdAt;
  }

  const limit = Math.min(filters.limit ?? 50, 200);
  const offset = filters.offset ?? 0;

  const [entries, total] = await Promise.all([
    prisma.permissionAuditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.permissionAuditLog.count({ where }),
  ]);

  // Collect unique actor IDs and fetch user info
  const actorIds = [...new Set(entries.map((e) => e.actorId))];
  const actors = actorIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, name: true, email: true, avatarUrl: true },
      })
    : [];
  const visible = await getVisiblePeople(prisma, readerId, workspaceId);
  const actorMap = new Map(actors.map((a) => [a.id, withoutAddress(visible, a)]));

  // An entry can outlive its project, so deleted projects count as well.
  const access = await getProjectAccess(prisma, readerId, workspaceId, { withDeleted: true });
  const isClosed = (e: (typeof entries)[number]): boolean => {
    const projectId = e.resourceType === "PROJECT" ? e.resourceId : e.targetType === "project" ? e.targetId : null;
    return projectId !== null && !canOpen(access, { projectId });
  };

  const data = entries.map((e) => ({
    id: e.id,
    workspaceId: e.workspaceId,
    actorId: e.actorId,
    actor: actorMap.get(e.actorId) ?? null,
    action: e.action,
    roleAction: e.roleAction,
    roleId: e.roleId,
    subjectType: e.subjectType,
    subjectId: e.subjectId,
    resourceType: e.resourceType,
    resourceId: e.resourceId,
    targetType: e.targetType,
    targetId: e.targetId,
    before: e.before,
    after: e.after,
    createdAt: e.createdAt,
    ...(isClosed(e) ? { resourceId: null, targetId: null, before: null, after: null, closed: true as const } : {}),
  }));

  return { data, meta: { total, page: Math.floor(offset / limit) + 1, pageSize: limit } };
}

// ─── workspace-guard helper (spec 078 §2) ───────────────────────────────────

/** :roleId → WorkspaceRole (direct workspaceId; no deletedAt). */
export const resolveWorkspaceRole: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.workspaceRole.findUnique({
    where: { id },
    select: { workspaceId: true },
  });
  return row ? { workspaceId: row.workspaceId } : null;
};
