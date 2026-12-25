import type { PrismaClient } from "@prisma/client";
import type { NodeState } from "@axon/shared-types";
import { projectAccessChanged } from "../project-access/index.js";

/**
 * When a project stage begins, whoever holds it becomes a member of its project (spec 086): somebody who sees only their
 * own projects could not do the stage otherwise. Asked with all stages after each step, so a stage that comes back or
 * gets another holder is covered, too. Nobody is taken out again.
 */
export async function addStageHolders(prisma: PrismaClient, workspaceId: string, nodeStates: readonly NodeState[]): Promise<void> {
  const held = nodeStates.flatMap(({ status, assigneeId, spawnedProjectId }) =>
    status === "active" && assigneeId && spawnedProjectId ? [{ projectId: spawnedProjectId, userId: assigneeId }] : [],
  );
  if (held.length === 0) return;
  // The project can be deleted for good, and a holder need not be a member of the workspace.
  const [projects, members] = await Promise.all([
    prisma.project.findMany({ where: { workspaceId, id: { in: held.map((row) => row.projectId) } }, select: { id: true } }),
    prisma.workspaceMember.findMany({
      where: { workspaceId, isActive: true, userId: { in: held.map((row) => row.userId) } },
      select: { userId: true },
    }),
  ]);
  const { count } = await prisma.projectMember.createMany({
    data: held.filter(
      (row) => projects.some(({ id }) => id === row.projectId) && members.some(({ userId }) => userId === row.userId),
    ),
    skipDuplicates: true,
  });
  if (count > 0) await projectAccessChanged({ workspaceId });
}
