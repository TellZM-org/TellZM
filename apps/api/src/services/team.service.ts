import type { PrismaClient } from "@prisma/client";
import type {
  CreateTeamInput,
  UpdateTeamInput,
  AddTeamMemberInput,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { refuseWithoutRight } from "./administrators.js";
import { changeAccess, getProjectAccess, projectAccessChanged, type AccessLossRefusal, type ProjectAccess } from "./project-access/index.js";
import { refuseStrongerRole } from "./role-limits.js";
import { logRoleAudit } from "./role.service.js";
import { getVisiblePeople, seesPerson, withoutAddress, type VisiblePeople } from "./visible-people.service.js";

// ─── Helpers ──────────────────────────────────────────────────

async function verifyWorkspaceMember(prisma: PrismaClient, workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

async function verifyTeamAccess(prisma: PrismaClient, teamId: string, userId: string) {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, workspaceId: true, leadId: true, roleId: true },
  });
  if (!team) return null;

  const member = await verifyWorkspaceMember(prisma, team.workspaceId, userId);
  if (!member) return null;

  return { team, member };
}

/** The right that changes every team; the lead changes the own one. */
const refuseTeams = (prisma: PrismaClient, workspaceId: string, userId: string) => refuseWithoutRight(prisma, { workspaceId, userId }, "manage_teams");

/** A guest changes nothing, also as the lead of a team. */
function leads({ team, member }: { team: { leadId: string | null }; member: { userId: string; role: string } }): boolean {
  return team.leadId === member.userId && member.role !== "GUEST";
}

type TeamLead = { id: string; name: string | null; email: string };

/** The lead, when the viewer may see this person. */
function visibleLead(visible: VisiblePeople, lead: TeamLead | null) {
  const shown = lead !== null && seesPerson(visible, lead.id) ? withoutAddress(visible, lead) : null;
  return { leadId: shown?.id ?? null, lead: shown };
}

const teamListInclude = {
  lead: { select: { id: true, name: true, email: true } },
  _count: { select: { members: true } },
};

const teamDetailInclude = {
  lead: { select: { id: true, name: true, email: true } },
  members: {
    include: {
      user: { select: { id: true, name: true, email: true, avatarUrl: true } },
    },
    orderBy: { joinedAt: "asc" as const },
  },
};

// ─── CRUD ─────────────────────────────────────────────────────

/** Null, or that this team is not one of the workspace. For whatever gives a project or a section to a team. */
export async function refuseForeignTeam(prisma: PrismaClient, workspaceId: string, teamId: string | null | undefined) {
  if (!teamId) return null;
  const team = await prisma.team.findFirst({ where: { id: teamId, workspaceId }, select: { id: true } });
  return team ? null : { error: "NOT_FOUND" as const, message: "Team not found" };
}

export async function listTeams(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<unknown[]>> {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };

  const teams = await prisma.team.findMany({
    where: { workspaceId },
    include: teamListInclude,
    orderBy: { name: "asc" },
  });
  const visible = await getVisiblePeople(prisma, userId, workspaceId);

  const result = teams.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    color: t.color,
    memberCount: t._count.members,
    ...visibleLead(visible, t.lead),
  }));

  return { data: result };
}

export async function getTeam(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
): Promise<ServiceResult<unknown>> {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    include: teamDetailInclude,
  });
  if (!team) return { error: "NOT_FOUND", message: "Team not found" };

  const member = await verifyWorkspaceMember(prisma, team.workspaceId, userId);
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };

  const visible = await getVisiblePeople(prisma, userId, team.workspaceId);
  const members = team.members
    .filter((m) => seesPerson(visible, m.userId))
    .map((m) => ({ ...m, user: withoutAddress(visible, m.user) }));
  return { data: { ...team, ...visibleLead(visible, team.lead), members } };
}

export async function createTeam(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: CreateTeamInput,
): Promise<ServiceResult<unknown>> {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };
  const refused = await refuseTeams(prisma, workspaceId, userId);
  if (refused) return refused;

  const team = await prisma.team.create({
    data: {
      workspaceId,
      name: data.name,
      description: data.description,
      color: data.color,
    },
    include: teamDetailInclude,
  });

  return { data: team };
}

export async function updateTeam(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
  data: UpdateTeamInput,
): Promise<ServiceResult<unknown>> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  const { team } = access;
  const isLead = leads(access);
  const refused = await refuseTeams(prisma, team.workspaceId, userId);
  if (refused && !isLead) return refused;

  // A body-borne leadId must be an ACTIVE member of the team's workspace —
  // anything else is "User not found" and nothing is stored (the response
  // include would otherwise return that user's name and email).
  if (data.leadId !== undefined && data.leadId !== null) {
    if (!(await isActiveWorkspaceMember(prisma, team.workspaceId, data.leadId))) {
      return { error: "NOT_FOUND", message: "User not found" };
    }
  }
  // A lead takes people in and out, so nobody makes themselves the lead of a team whose role they could not give.
  if (data.leadId !== undefined && data.leadId !== team.leadId && !isLead) {
    const tooWide = await refuseStrongerTeam(prisma, team, userId);
    if (tooWide) return tooWide;
  }

  const updated = await prisma.$transaction(async (tx) => {
    // The list of the members shows who leads: it says the same as the team.
    if (data.leadId !== undefined) {
      await tx.teamMember.updateMany({ where: { teamId, role: "LEAD" }, data: { role: "MEMBER" } });
      if (data.leadId !== null) await tx.teamMember.updateMany({ where: { teamId, userId: data.leadId }, data: { role: "LEAD" } });
    }
    return tx.team.update({
      where: { id: teamId },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.color !== undefined && { color: data.color }),
        ...(data.leadId !== undefined && { leadId: data.leadId }),
      },
      include: teamDetailInclude,
    });
  });
  if (updated.leadId !== team.leadId) {
    await logRoleAudit(prisma, team.workspaceId, userId, "team_lead_changed", {
      targetType: "team",
      targetId: teamId,
      before: { leadId: team.leadId },
      after: { leadId: updated.leadId },
    });
  }

  return { data: updated };
}

/** The role of a team is given and taken with the team: by adding and removing people, and by deleting it (spec 088). */
async function refuseStrongerTeam(prisma: PrismaClient, team: { workspaceId: string; roleId: string | null }, actorId: string) {
  const role = team.roleId === null ? null : await prisma.workspaceRole.findUnique({ where: { id: team.roleId } });
  return refuseStrongerRole(prisma, { workspaceId: team.workspaceId, actorId }, [role]);
}

export async function deleteTeam(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
  confirmed?: string,
): Promise<ServiceResult<{ deleted: true }> | AccessLossRefusal> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  const refused = await refuseTeams(prisma, access.team.workspaceId, userId);
  if (refused) return refused;
  const tooWide = await refuseStrongerTeam(prisma, access.team, userId);
  if (tooWide) return tooWide;

  const { workspaceId } = access.team;
  const saved = await changeAccess(prisma, { workspaceId, actorId: userId, confirmed }, (tx) =>
    tx.team.delete({ where: { id: teamId }, select: { name: true, roleId: true } }),
  );
  if ("error" in saved) return saved;
  await logRoleAudit(prisma, workspaceId, userId, "team_deleted", {
    targetType: "team",
    targetId: teamId,
    before: saved.value,
    closed: saved.closed,
  });
  return { data: { deleted: true } };
}

// ─── Members ─────────────────────────────────────────────────

class OpensMore extends Error {}

function opensMore(before: ProjectAccess, after: ProjectAccess): boolean {
  if (before.all) return false;
  if (after.all) return true;
  const known = new Set(before.projectIds);
  return after.projectIds.some((id) => !known.has(id));
}

export async function addMember(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
  data: AddTeamMemberInput,
): Promise<ServiceResult<unknown>> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  const { team } = access;
  const isLead = leads(access);
  const refused = await refuseTeams(prisma, team.workspaceId, userId);
  if (refused && !isLead) return refused;

  // Verify target user is a workspace member
  const targetMember = await verifyWorkspaceMember(prisma, team.workspaceId, data.userId);
  if (!targetMember) return { error: "NOT_FOUND", message: "User is not a member of this workspace" };

  const existing = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId: data.userId } },
  });
  if (existing) return { error: "CONFLICT", message: "User is already a member of this team" };

  const { workspaceId } = team;
  // The person gets the rights of the team's role, also when they add themselves.
  const tooWide = await refuseStrongerTeam(prisma, team, userId);
  if (tooWide) return tooWide;

  const teamMember = await prisma
    .$transaction(async (tx) => {
      const before = await getProjectAccess(tx, userId, workspaceId);
      const created = await tx.teamMember.create({
        data: { teamId, userId: data.userId, role: data.role },
        include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } },
      });
      // With the setting "team" a lead could open everybody's projects by adding them.
      if (refused && opensMore(before, await getProjectAccess(tx, userId, workspaceId))) throw new OpensMore();
      return created;
    })
    .catch((err: unknown) => {
      if (err instanceof OpensMore) return null;
      throw err;
    });
  if (teamMember === null) {
    return { error: "FORBIDDEN", message: "This person would open projects to you that are closed to you. Ask an admin to add them to the team." };
  }

  await logRoleAudit(prisma, workspaceId, userId, "team_member_added", {
    ...(team.roleId === null ? {} : { roleId: team.roleId }),
    targetType: "team",
    targetId: teamId,
    after: { userId: data.userId },
  });
  // Projects can open to the new member and to the others of the team.
  await projectAccessChanged({ workspaceId, rights: true });
  const visible = await getVisiblePeople(prisma, userId, workspaceId);
  return { data: { ...teamMember, user: withoutAddress(visible, teamMember.user) } };
}

export async function removeMember(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
  targetUserId: string,
  confirmed?: string,
): Promise<ServiceResult<{ deleted: true }> | AccessLossRefusal> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  const { team } = access;
  const isLead = leads(access);
  const refused = await refuseTeams(prisma, team.workspaceId, userId);
  if (refused && !isLead) return refused;
  // A lead decides who leaves their team, whatever its role is, and everybody may leave themselves.
  const tooWide = isLead || targetUserId === userId ? null : await refuseStrongerTeam(prisma, team, userId);
  if (tooWide) return tooWide;

  const existing = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId: targetUserId } },
  });
  if (!existing) return { error: "NOT_FOUND", message: "User is not a member of this team" };

  // Cannot remove the last member
  const memberCount = await prisma.teamMember.count({ where: { teamId } });
  if (memberCount <= 1) return { error: "FORBIDDEN", message: "Cannot remove the last member of a team" };

  const { workspaceId } = team;
  const saved = await changeAccess(prisma, { workspaceId, actorId: userId, confirmed }, (tx) =>
    tx.teamMember.delete({ where: { teamId_userId: { teamId, userId: targetUserId } } }),
  );
  if ("error" in saved) return saved;
  await logRoleAudit(prisma, workspaceId, userId, "team_member_removed", {
    targetType: "team",
    targetId: teamId,
    before: { userId: targetUserId },
    closed: saved.closed,
  });

  return { data: { deleted: true } };
}
