import type { PrismaClient } from "@prisma/client";
import { getRealtimeSocketService } from "../lib/realtime-slot.js";
import { projectAccessChanged } from "./project-access/index.js";

// Live events about a task (spec 086, contracts/realtime.md). They carry its content, so they go to the people who can
// open its project and to those who have the task, or one above it, by an assignment, never to the whole workspace.

export type TaskPlace = { id: string; workspaceId: string; projectId: string; parentTaskId: string | null };

/** Deeper than anybody nests, so that a wrong loop of parents in the data ends. */
const MAX_DEPTH = 25;

/** The ids of a task and of all tasks above it. */
export async function withTasksAbove(prisma: PrismaClient, task: Pick<TaskPlace, "id" | "parentTaskId">): Promise<string[]> {
  const ids = [task.id];
  let above = task.parentTaskId;
  while (above !== null && !ids.includes(above) && ids.length < MAX_DEPTH) {
    ids.push(above);
    above = (await prisma.task.findUnique({ where: { id: above }, select: { parentTaskId: true } }))?.parentTaskId ?? null;
  }
  return ids;
}

/** Sends an event about a task that did not change its place. An id is enough when the caller has no more. */
export async function emitAboutTask(
  prisma: PrismaClient,
  task: string | TaskPlace,
  event: string,
  payload: unknown,
  senderSocketId?: string,
): Promise<void> {
  const socket = getRealtimeSocketService();
  if (!socket) return;
  const place =
    typeof task === "string"
      ? await prisma.task.findUnique({ where: { id: task }, select: { id: true, workspaceId: true, projectId: true, parentTaskId: true } })
      : task;
  if (place === null) return;
  const about = { projectId: place.projectId, taskIds: await withTasksAbove(prisma, place) };
  socket.emitToProject(place.workspaceId, about, event, payload, senderSocketId);
}

type Assigned = { workspaceId: string; projectId: string; assigneeId: string | null };

/**
 * An assignment opens a task, and a move takes it to another project. Before the events of these changes go out, the
 * people get their live rooms, so that a new assignee hears of their own task.
 */
export async function openTasksToAssignees(changes: readonly { before?: Assigned; task: Assigned }[]): Promise<void> {
  const byWorkspace = new Map<string, Set<string> | "everybody">();
  for (const { before, task } of changes) {
    const known = byWorkspace.get(task.workspaceId);
    if (known === "everybody") continue;
    // The tasks below went along, with assignees of their own.
    if (before !== undefined && before.projectId !== task.projectId) {
      byWorkspace.set(task.workspaceId, "everybody");
      continue;
    }
    if ((before?.assigneeId ?? null) === task.assigneeId) continue;
    const people = known ?? new Set<string>();
    for (const userId of [before?.assigneeId, task.assigneeId]) if (userId) people.add(userId);
    byWorkspace.set(task.workspaceId, people);
  }
  for (const [workspaceId, people] of byWorkspace) {
    await projectAccessChanged(people === "everybody" ? { workspaceId } : { workspaceId, userIds: [...people] });
  }
}
