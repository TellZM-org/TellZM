import type { PrismaClient } from "@prisma/client";
import { decideOpenProjects, mayHaveAssignedTasks } from "./decide.js";
import { factsOf, loadAccessSnapshot } from "./facts.js";

// The rooms of live updates that carry project content (spec 086, contracts/realtime.md). The server puts a connection
// into them; a client cannot ask for one. Everything else about a project never goes to the room of the workspace.

/** People who see every project of a workspace. */
export const allProjectsRoom = (workspaceId: string): string => `projects:${workspaceId}`;
/** Limited people, for each project that is open to them. */
export const projectRoom = (projectId: string): string => `project:${projectId}`;
/** Limited people, for each task assigned to them in a closed project. Events name the tasks above theirs, too. */
export const taskRoom = (taskId: string): string => `task:${taskId}`;

export const isProjectRoom = (room: string): boolean => /^(?:projects|project|task):/.test(room);

/** The rooms of each of these people. Somebody who is no active member gets none. */
export async function projectRoomsOf(
  prisma: PrismaClient,
  workspaceId: string,
  userIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const rooms = new Map([...new Set(userIds)].map((userId) => [userId, new Set<string>()]));
  const snapshot = await loadAccessSnapshot(prisma, workspaceId, { userIds: [...rooms.keys()] });
  const open = new Map<string, ReadonlySet<string>>();
  for (const [userId, own] of rooms) {
    const facts = factsOf(snapshot, userId);
    if (facts === null) continue;
    const decision = decideOpenProjects(facts);
    if (decision.all) {
      own.add(allProjectsRoom(workspaceId));
      continue;
    }
    for (const projectId of decision.projectIds) own.add(projectRoom(projectId));
    if (mayHaveAssignedTasks(facts)) open.set(userId, new Set(decision.projectIds));
  }
  if (open.size === 0) return rooms;
  const assigned = await prisma.task.findMany({
    where: { workspaceId, assigneeId: { in: [...open.keys()] }, deletedAt: null, project: { deletedAt: null } },
    select: { id: true, projectId: true, assigneeId: true },
  });
  for (const task of assigned) {
    if (task.assigneeId === null || open.get(task.assigneeId)?.has(task.projectId) !== false) continue;
    rooms.get(task.assigneeId)?.add(taskRoom(task.id));
  }
  return rooms;
}
