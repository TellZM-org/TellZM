import type { PrismaClient } from "@prisma/client";
import { scheduleSeatSync } from "../edition/entitlements.js";
import { normalizeCapabilities, type CreateRoleInput, type UpdateRoleInput } from "@axon/shared-types";
import { getEffectiveCapabilities } from "./permission-resolver.service.js";
import type { WorkspaceResolver } from "../lib/workspace-guard.js";
import { notifyUserAccessChanged } from "./page/live/access-notify.js";

const MAX_ROLES_PER_WORKSPACE = 50;

async function logRoleAudit(
  prisma: PrismaClient,
  workspaceId: string,
  actorId: string,
  action: string,
  opts: {
    roleId?: string;
    targetType?: string;
    targetId?: string;
    before?: Record<string, boolean> | null;
    after?: Record<string, boolean> | null;
  },
) {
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
      after: opts.after ?? undefined,
    },
  });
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

  const data = roles.map((r) => ({
    id: r.id,
    workspaceId: r.workspaceId,
    name: r.name,
    description: r.description,
    isBuiltIn: r.isBuiltIn,
    capabilities: shownCapabilities(r.capabilities),
    memberCount: r._count.members,
    teamCount: r._count.teams,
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

  const role = await prisma.workspaceRole.create({
    data: {
      workspaceId,
      name: data.name,
      description: data.description,
      isBuiltIn: false,
      capabilities: normalizeCapabilities(data.capabilities),
    },
  });

  await logRoleAudit(prisma, workspaceId, actorId, "role_created", {
    roleId: role.id,
    after: data.capabilities as Record<string, boolean>,
  });

  return { data: role };
}

export async function updateRole(
  prisma: PrismaClient,
  roleId: string,
  workspaceId: string,
  data: UpdateRoleInput,
  actorId: string,
) {
  const role = await prisma.workspaceRole.findUnique({ where: { id: roleId } });
  if (!role || role.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Role not found" };
  }

  // Block editing the Owner built-in role
  if (role.isBuiltIn && role.name === "Owner") {
    return { error: "FORBIDDEN" as const, message: "Cannot modify the Owner role" };
  }

  // If renaming, check uniqueness
  if (data.name && data.name !== role.name) {
    const existing = await prisma.workspaceRole.findUnique({
      where: { workspaceId_name: { workspaceId, name: data.name } },
    });
    if (existing) {
      return { error: "CONFLICT" as const, message: "A role with this name already exists" };
    }
  }

  const oldCapabilities = role.capabilities as Record<string, boolean> | null;

  const updated = await prisma.workspaceRole.update({
    where: { id: roleId },
    data: {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.capabilities !== undefined && { capabilities: normalizeCapabilities(data.capabilities) }),
    },
  });

  await logRoleAudit(prisma, workspaceId, actorId, "role_updated", {
    roleId,
    before: oldCapabilities,
    after: data.capabilities as Record<string, boolean> | undefined ?? null,
  });

  return { data: updated };
}

export async function deleteRole(
  prisma: PrismaClient,
  roleId: string,
  workspaceId: string,
  actorId: string,
) {
  const role = await prisma.workspaceRole.findUnique({ where: { id: roleId } });
  if (!role || role.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Role not found" };
  }

  if (role.isBuiltIn) {
    return { error: "FORBIDDEN" as const, message: "Cannot delete a built-in role" };
  }

  // Find the "Member" built-in role to reassign orphaned members/teams
  const memberRole = await prisma.workspaceRole.findUnique({
    where: { workspaceId_name: { workspaceId, name: "Member" } },
  });
  if (!memberRole) {
    return { error: "INTERNAL" as const, message: "Built-in Member role not found" };
  }

  const oldCapabilities = role.capabilities as Record<string, boolean> | null;

  await prisma.$transaction(async (tx) => {
    // Reassign workspace members using this role
    await tx.workspaceMember.updateMany({
      where: { roleId: roleId },
      data: { roleId: memberRole.id },
    });

    // Reassign teams using this role
    await tx.team.updateMany({
      where: { roleId: roleId },
      data: { roleId: memberRole.id },
    });

    // Delete the role
    await tx.workspaceRole.delete({ where: { id: roleId } });
  });

  await logRoleAudit(prisma, workspaceId, actorId, "role_deleted", {
    roleId,
    before: oldCapabilities,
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

export async function assignRoleToMember(
  prisma: PrismaClient,
  memberId: string,
  roleId: string,
  workspaceId: string,
  actorId: string,
) {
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

  const updated = await prisma.workspaceMember.update({
    where: { id: memberId },
    data: { roleId },
  });

  notifyUserAccessChanged(updated.userId);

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
  });

  return { data: updated };
}

export async function assignRoleToTeam(
  prisma: PrismaClient,
  teamId: string,
  roleId: string | null,
  workspaceId: string,
  actorId: string,
) {
  const team = await prisma.team.findUnique({ where: { id: teamId } });
  if (!team || team.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Team not found" };
  }

  if (roleId !== null) {
    const role = await prisma.workspaceRole.findUnique({ where: { id: roleId } });
    if (!role || role.workspaceId !== workspaceId) {
      return { error: "NOT_FOUND" as const, message: "Role not found" };
    }
  }

  const updated = await prisma.team.update({
    where: { id: teamId },
    data: { roleId },
  });

  await logRoleAudit(prisma, workspaceId, actorId, "role_assigned_to_team", {
    roleId: roleId ?? undefined,
    targetType: "team",
    targetId: teamId,
  });

  return { data: updated };
}

export async function getMyCapabilities(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
) {
  const result = await getEffectiveCapabilities(prisma, userId, workspaceId);
  return { data: result };
}

export async function getPermissionAuditLog(
  prisma: PrismaClient,
  workspaceId: string,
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
  const actorMap = new Map(actors.map((a) => [a.id, a]));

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
