import type { PrismaClient } from "@prisma/client";
import { getProjectAccess, projectWhere, taskWhere } from "../project-access/index.js";
import { PERSON } from "../../lib/person-select.js";

async function verifyWorkspaceMember(prisma: PrismaClient, workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

export async function getResponsibilityMatrix(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
) {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  // Processes and tasks of open projects only.
  const access = await getProjectAccess(prisma, userId, workspaceId);

  // Active (non-archived) process templates only
  const templates = await prisma.processTemplate.findMany({
    where: { workspaceId, archivedAt: null, project: projectWhere(access) },
    include: {
      project: { select: { id: true, name: true, slug: true } },
      ownerTeam: { select: { id: true, name: true, color: true } },
      responsibleUser: { select: PERSON },
    },
    orderBy: { updatedAt: "desc" },
  });

  // All teams in the workspace
  const teams = await prisma.team.findMany({
    where: { workspaceId },
    select: { id: true, name: true, color: true },
    orderBy: { name: "asc" },
  });

  // Compute, per process, which teams are involved by counting tasks where any
  // assignee is a member of that team. We do this in one grouped query per
  // process. The "task count" cell counts tasks per (process, team) pair.
  // For v1 the involvement signal is just having one or more assigned tasks
  // owned by a member of that team.
  const teamMemberRows = await prisma.teamMember.findMany({
    where: { team: { workspaceId } },
    select: { teamId: true, userId: true },
  });
  const userToTeams = new Map<string, Set<string>>();
  for (const tm of teamMemberRows) {
    let set = userToTeams.get(tm.userId);
    if (!set) {
      set = new Set();
      userToTeams.set(tm.userId, set);
    }
    set.add(tm.teamId);
  }

  const processes = await Promise.all(
    templates.map(async (t) => {
      // All tasks belonging to template's own project + all clones
      const tasks = await prisma.task.findMany({
        where: taskWhere(access, { assigned: false }, {
          OR: [{ projectId: t.projectId }, { project: { processTemplateId: t.id } }],
        }),
        select: { assigneeId: true },
      });

      const cells: Record<string, { taskCount: number }> = {};
      for (const team of teams) cells[team.id] = { taskCount: 0 };

      for (const task of tasks) {
        if (!task.assigneeId) continue;
        const teamIds = userToTeams.get(task.assigneeId);
        if (!teamIds) continue;
        for (const teamId of teamIds) {
          if (cells[teamId]) cells[teamId].taskCount += 1;
        }
      }

      // Always include the owner team — even if no tasks are assigned yet,
      // ownership itself is a form of involvement.
      const ownerCell = cells[t.ownerTeamId];
      if (ownerCell) {
        cells[t.ownerTeamId] = { taskCount: Math.max(ownerCell.taskCount, 1) };
      }

      return {
        id: t.id,
        name: t.project.name,
        slug: t.project.slug,
        ownerTeamId: t.ownerTeamId,
        responsibleUser: t.responsibleUser,
        cells,
      };
    }),
  );

  return { data: { teams, processes } };
}
