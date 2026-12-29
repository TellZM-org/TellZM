import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { SpaceRoleDTO } from "@axon/shared-types";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { seesPerson, withoutAddress, type VisiblePeople } from "../visible-people.service.js";

const ROLE_HIERARCHY: Record<string, number> = {
  viewer: 1,
  contributor: 2,
  manager: 3,
};

export async function checkSpaceAccess(
  prisma: PrismaClient,
  spaceId: string,
  userId: string,
  minRole: "viewer" | "contributor" | "manager",
): Promise<boolean> {
  // Load space to get workspaceId — a space in a soft-deleted workspace is
  // unreachable for EVERYONE (members, the creator and role holders alike).
  const space = await prisma.space.findFirst({
    where: { id: spaceId, deletedAt: null },
    select: { workspaceId: true, createdById: true, workspace: { select: { deletedAt: true } } },
  });
  if (!space || space.workspace.deletedAt !== null) return false;

  // A membership row that EXISTS must be current: an offboarded member's
  // creator / direct / team role rows must not keep the door open. A user with
  // NO membership row (an external collaborator) keeps the paths below.
  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: space.workspaceId, userId },
    select: { isActive: true, role: true },
  });
  if (membership && !membership.isActive) return false;

  // The space creator has manager-level access as long as they are a member. Somebody who was removed has no
  // membership row, like a helper from outside, and needs a role in the space like one.
  if (membership && space.createdById === userId) return true;

  // Workspace admins/owners always have full access
  if (membership && (membership.role === "OWNER" || membership.role === "ADMIN")) return true;

  // Check direct user role
  const userRole = await prisma.spaceRole.findFirst({
    where: { spaceId, subjectType: "user", subjectId: userId },
  });
  if (userRole && (ROLE_HIERARCHY[userRole.role] ?? 0) >= (ROLE_HIERARCHY[minRole] ?? 0)) return true;

  // Check team-based roles
  const teamMembers = await prisma.teamMember.findMany({
    where: { userId },
    select: { teamId: true },
  });
  if (teamMembers.length > 0) {
    const teamRoles = await prisma.spaceRole.findMany({
      where: {
        spaceId,
        subjectType: "team",
        subjectId: { in: teamMembers.map((t) => t.teamId) },
      },
    });
    for (const role of teamRoles) {
      if ((ROLE_HIERARCHY[role.role] ?? 0) >= (ROLE_HIERARCHY[minRole] ?? 0)) return true;
    }
  }

  return false;
}

export async function getUserRole(
  prisma: PrismaClient,
  spaceId: string,
  userId: string,
): Promise<string | null> {
  const space = await prisma.space.findFirst({
    where: { id: spaceId, deletedAt: null },
    select: { workspaceId: true, createdById: true, workspace: { select: { deletedAt: true } } },
  });
  if (!space || space.workspace.deletedAt !== null) return null;

  // A membership row that EXISTS must be current — see checkSpaceAccess.
  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: space.workspaceId, userId },
    select: { isActive: true, role: true },
  });
  if (membership && !membership.isActive) return null;

  if (membership && space.createdById === userId) return "manager";

  if (membership && (membership.role === "OWNER" || membership.role === "ADMIN")) return "manager";

  const userRole = await prisma.spaceRole.findFirst({
    where: { spaceId, subjectType: "user", subjectId: userId },
  });
  if (userRole) return userRole.role;

  // Check team roles, take highest
  const teamMembers = await prisma.teamMember.findMany({
    where: { userId },
    select: { teamId: true },
  });
  if (teamMembers.length > 0) {
    const teamRoles = await prisma.spaceRole.findMany({
      where: {
        spaceId,
        subjectType: "team",
        subjectId: { in: teamMembers.map((t) => t.teamId) },
      },
    });
    let best: string | null = null;
    for (const role of teamRoles) {
      if (!best || (ROLE_HIERARCHY[role.role] ?? 0) > (ROLE_HIERARCHY[best] ?? 0)) {
        best = role.role;
      }
    }
    return best;
  }

  return null;
}

export async function setRole(
  prisma: PrismaClient,
  input: { spaceId: string; subjectType: string; subjectId: string; role: string },
): Promise<ServiceResult<SpaceRoleDTO>> {
  const space = await prisma.space.findFirst({
    where: { id: input.spaceId, deletedAt: null },
  });
  if (!space) return { error: "NOT_FOUND", message: "Space not found" };

  // A team role grants access to EVERY member of the team, so the team must be
  // one of THIS workspace's. A user subject must be an active member of that
  // workspace: setRole stores and echoes the subject's name, so an arbitrary
  // user id would hand out that person's identity. A non-member is the same
  // "User not found" a missing id gets, and nothing is stored. (Existing
  // external collaborators keep the roles they already hold — see
  // resolveReachableSpace — but new role grants through this route are
  // members-only.)
  if (input.subjectType === "team") {
    const team = await prisma.team.findFirst({
      where: { id: input.subjectId, workspaceId: space.workspaceId },
      select: { id: true },
    });
    if (!team) return { error: "NOT_FOUND", message: "Team not found in this workspace" };
  } else if (input.subjectType === "user") {
    if (!(await isActiveWorkspaceMember(prisma, space.workspaceId, input.subjectId))) {
      return { error: "NOT_FOUND", message: "User not found" };
    }
  }

  const role = await prisma.spaceRole.upsert({
    where: {
      spaceId_subjectType_subjectId: {
        spaceId: input.spaceId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
      },
    },
    create: {
      spaceId: input.spaceId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      role: input.role,
    },
    update: { role: input.role },
  });

  const subjectName = await resolveSubjectName(prisma, input.subjectType, input.subjectId, { all: true });

  return {
    data: {
      id: role.id,
      spaceId: role.spaceId,
      subjectType: role.subjectType,
      subjectId: role.subjectId,
      subjectName,
      role: role.role,
    },
  };
}

export async function removeRole(
  prisma: PrismaClient,
  roleId: string,
): Promise<ServiceResult<{ roleId: string }>> {
  const role = await prisma.spaceRole.findUnique({ where: { id: roleId } });
  if (!role) return { error: "NOT_FOUND", message: "Role not found" };
  await prisma.spaceRole.delete({ where: { id: roleId } });
  return { data: { roleId } };
}

export async function listRoles(
  prisma: PrismaClient,
  spaceId: string,
  visible: VisiblePeople,
): Promise<ServiceResult<SpaceRoleDTO[]>> {
  const roles = await prisma.spaceRole.findMany({
    where: { spaceId },
    orderBy: { createdAt: "asc" },
  });

  const dtos: SpaceRoleDTO[] = [];
  for (const r of roles) {
    if (r.subjectType === "user" && !seesPerson(visible, r.subjectId)) continue;
    const subjectName = await resolveSubjectName(prisma, r.subjectType, r.subjectId, visible);
    dtos.push({
      id: r.id,
      spaceId: r.spaceId,
      subjectType: r.subjectType,
      subjectId: r.subjectId,
      subjectName,
      role: r.role,
    });
  }

  return { data: dtos };
}

async function resolveSubjectName(
  prisma: PrismaClient,
  subjectType: string,
  subjectId: string,
  visible: VisiblePeople,
): Promise<string> {
  if (subjectType === "user") {
    const user = await prisma.user.findUnique({ where: { id: subjectId }, select: { id: true, name: true, email: true } });
    if (!user) return "Unknown";
    const { name, email } = withoutAddress(visible, user);
    return name ?? email;
  }
  if (subjectType === "team") {
    const team = await prisma.team.findUnique({ where: { id: subjectId }, select: { name: true } });
    return team?.name ?? "Unknown";
  }
  return "Unknown";
}
