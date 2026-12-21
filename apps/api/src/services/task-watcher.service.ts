import type { PrismaClient } from "@prisma/client";
import { verifyTaskAccess } from "./task-access.js";
import { checkPermission, getAccessibleProjectIds } from "./permission-check.js";
import { dispatchNotification } from "./notification-dispatcher.service.js";
import type { TaskChange, TaskSnapshot } from "./task-events.js";
import { getRealtimeSocketService } from "../lib/realtime-slot.js";
import { reportError } from "../lib/instrument.js";
import { appUrl } from "../lib/public-urls.js";

// Minimal task watchers (spec 080, T120, research R17 D1). A watcher follows a task: the watch
// is a row in TaskWatcher, and the people who watch a task hear of its status and assignee changes
// and its new comments (task.watched_update), except the person who made the change.
//
// Access (contracts/api.md "Task watchers"):
//   - list, and watch for yourself: you must see the task. An active member sees every project but
//     a GUEST, who sees only the projects it is granted.
//   - watch someone else, or unwatch someone else: the task must be visible to you and you need
//     edit access to it (not a GUEST, and the project's EDIT level).
//   - the person added must be an active member who can see the task; otherwise the answer is INVALID_WATCHER.
// A task that is in the trash, or one the caller cannot see, answers NOT_FOUND, the same as a missing task.

export type TaskWatcherDTO = { userId: string; name: string | null; createdAt: Date };

export type WatcherFailure = {
  error: "NOT_FOUND" | "FORBIDDEN" | "INVALID_WATCHER";
  message: string;
};

export type WatcherOptions = {
  /** The request's socket, excluded from the live event. Absent for a workflow action. */
  senderSocketId?: string;
};

/** A change a watcher is told about. One notification per watcher per call, however many changes it lists. */
export type WatchedChange =
  | { kind: "status"; to: string }
  | { kind: "assignee"; toUserId: string | null }
  | { kind: "comment" };

type TaskRef = { id: string; workspaceId: string; projectId: string };
type Access = { task: TaskRef; member: { role: string } };

const WATCHER_SELECT = {
  userId: true,
  createdAt: true,
  user: { select: { name: true } },
} as const;

function toWatcher(row: { userId: string; createdAt: Date; user: { name: string | null } }): TaskWatcherDTO {
  return { userId: row.userId, name: row.user.name, createdAt: row.createdAt };
}

/** Whether the person may see the task's project: an active member, and for a GUEST a granted project. */
async function canSee(prisma: PrismaClient, task: TaskRef, userId: string): Promise<boolean> {
  const visible = await getAccessibleProjectIds(prisma, userId, task.workspaceId);
  return visible.includes(task.projectId);
}

/** The task, when the person may see it and it is not in the trash. */
async function viewableTask(prisma: PrismaClient, taskId: string, userId: string): Promise<Access | null> {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return null;
  const live = await prisma.task.findFirst({ where: { id: taskId, deletedAt: null }, select: { id: true } });
  if (!live) return null;
  if (!(await canSee(prisma, access.task, userId))) return null;
  return access;
}

/** Edit access, as the task writes check it: not a GUEST, and the project's EDIT level. */
async function canEdit(prisma: PrismaClient, access: Access, userId: string): Promise<boolean> {
  if (access.member.role === "GUEST") return false;
  return checkPermission(prisma, userId, access.task.workspaceId, "PROJECT", "EDIT", access.task.projectId);
}

/**
 * The socket event for a watcher change. It goes out as `task:updated` carrying the full list of
 * watcher ids, so the open task panels in the workspace can refresh. Never throws.
 */
async function publishWatchers(prisma: PrismaClient, task: TaskRef, opts: WatcherOptions): Promise<void> {
  try {
    const rows = await prisma.taskWatcher.findMany({ where: { taskId: task.id }, select: { userId: true } });
    getRealtimeSocketService()?.emitToWorkspace(
      task.workspaceId,
      "task:updated",
      { taskId: task.id, changes: { watcherIds: rows.map((row) => row.userId) } },
      opts.senderSocketId,
    );
  } catch (err) {
    reportError(err, { tags: { area: "task-watchers", sink: "socket", taskId: task.id } });
  }
}

/** The people watching a task, oldest watch first. */
export async function listWatchers(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
): Promise<{ data: TaskWatcherDTO[] } | WatcherFailure> {
  const access = await viewableTask(prisma, taskId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Task not found" };
  const rows = await prisma.taskWatcher.findMany({
    where: { taskId },
    orderBy: { createdAt: "asc" },
    select: WATCHER_SELECT,
  });
  return { data: rows.map(toWatcher) };
}

/**
 * Adds a watcher. `userId` defaults to the caller. The watch is idempotent: someone already watching
 * the task is answered with the existing watcher, and nothing is written.
 */
export async function watchTask(
  prisma: PrismaClient,
  taskId: string,
  actorId: string,
  userId: string = actorId,
  opts: WatcherOptions = {},
): Promise<{ data: TaskWatcherDTO } | WatcherFailure> {
  const access = await viewableTask(prisma, taskId, actorId);
  if (!access) return { error: "NOT_FOUND", message: "Task not found" };

  if (userId !== actorId) {
    if (!(await canEdit(prisma, access, actorId))) return { error: "FORBIDDEN", message: "Insufficient permissions" };
    if (!(await canSee(prisma, access.task, userId))) {
      return { error: "INVALID_WATCHER", message: "That person cannot see this task" };
    }
  }

  const row = await prisma.taskWatcher.upsert({
    where: { taskId_userId: { taskId, userId } },
    create: { taskId, userId },
    update: {},
    select: WATCHER_SELECT,
  });
  await publishWatchers(prisma, access.task, opts);
  return { data: toWatcher(row) };
}

/**
 * Removes a watcher. Yourself: any active member of the task's workspace may. Someone else: the
 * task must be visible to you and you need edit access. Removing a watch that is not there is not an error.
 */
export async function unwatchTask(
  prisma: PrismaClient,
  taskId: string,
  actorId: string,
  userId: string,
  opts: WatcherOptions = {},
): Promise<{ data: { deleted: true } } | WatcherFailure> {
  const access = userId === actorId
    ? await verifyTaskAccess(prisma, taskId, actorId)
    : await viewableTask(prisma, taskId, actorId);
  if (!access) return { error: "NOT_FOUND", message: "Task not found" };
  if (userId !== actorId && !(await canEdit(prisma, access, actorId))) {
    return { error: "FORBIDDEN", message: "Insufficient permissions" };
  }

  await prisma.taskWatcher.deleteMany({ where: { taskId, userId } });
  await publishWatchers(prisma, access.task, opts);
  return { data: { deleted: true } };
}

/**
 * The watched changes one task change makes: a status change and an assignee change. Other changes
 * (priority, due date, a move) tell no watcher anything.
 */
export function watchedChangesOf(change: TaskChange<TaskSnapshot>): WatchedChange[] {
  if (change.kind !== "updated") return [];
  const changes: WatchedChange[] = [];
  if (change.changed.includes("status")) changes.push({ kind: "status", to: change.task.status });
  if (change.changed.includes("assigneeId")) changes.push({ kind: "assignee", toUserId: change.task.assigneeId });
  return changes;
}

/**
 * The absolute link to a task: the project's board with the task panel open. The web reads the panel's
 * task from the `taskId` query parameter (useTaskPanel), the same as the space notices build theirs from APP_URL.
 */
export function taskUrl(workspaceSlug: string, projectId: string, taskId: string): string {
  return `${appUrl()}/${workspaceSlug}/projects/${projectId}/board?taskId=${taskId}`;
}

/** The plain sentences a watcher reads for a set of changes. */
async function sentencesFor(prisma: PrismaClient, changes: WatchedChange[]): Promise<string[]> {
  const sentences: string[] = [];
  for (const change of changes) {
    if (change.kind === "status") {
      sentences.push(`Status changed to ${change.to}`);
    } else if (change.kind === "comment") {
      sentences.push("A new comment was added");
    } else if (change.toUserId === null) {
      sentences.push("Assignee removed");
    } else {
      const user = await prisma.user.findUnique({ where: { id: change.toUserId }, select: { name: true } });
      sentences.push(`Assigned to ${user?.name?.trim() || "a member"}`);
    }
  }
  return sentences;
}

/**
 * Tells the watchers of a task about a change: every watcher except `actorId`, once each, through
 * dispatchNotification (type task.watched_update). A watcher who can no longer see the task is left out.
 * Called after the change is committed. It never throws, so a failure here cannot fail the write.
 */
export async function notifyTaskWatchers(
  prisma: PrismaClient,
  args: { taskId: string; actorId: string | null; changes: WatchedChange[]; /** Told in another way already. */ except?: string[] },
): Promise<void> {
  if (args.changes.length === 0) return;
  try {
    const task = await prisma.task.findUnique({
      where: { id: args.taskId },
      select: { id: true, title: true, workspaceId: true, projectId: true, deletedAt: true },
    });
    if (!task || task.deletedAt !== null) return;

    const watchers = await prisma.taskWatcher.findMany({
      where: { taskId: task.id, userId: { notIn: [...(args.actorId === null ? [] : [args.actorId]), ...(args.except ?? [])] } },
      select: { userId: true },
    });
    if (watchers.length === 0) return;

    const sentences = await sentencesFor(prisma, args.changes);
    const workspace = await prisma.workspace.findUnique({ where: { id: task.workspaceId }, select: { slug: true } });
    if (!workspace) return;
    const url = taskUrl(workspace.slug, task.projectId, task.id);
    for (const watcher of watchers) {
      try {
        if (!(await canSee(prisma, task, watcher.userId))) continue;
        let sentenceIdx = 0;
        const watcherSentences: string[] = [];
        for (const change of args.changes) {
          const sentence = sentences[sentenceIdx++] ?? "";
          if (change.kind === "assignee" && change.toUserId === watcher.userId) continue;
          if (sentence) watcherSentences.push(sentence);
        }
        if (watcherSentences.length === 0) continue;
        await dispatchNotification(prisma, {
          typeKey: "task.watched_update",
          userId: watcher.userId,
          workspaceId: task.workspaceId,
          title: `Update on a task you follow: ${task.title}`,
          body: watcherSentences.join(". "),
          data: {
            taskId: task.id,
            projectId: task.projectId,
            url,
            changes: watcherSentences,
          },
        });
      } catch (err) {
        reportError(err, { tags: { area: "task-watchers", sink: "notify", taskId: task.id } });
      }
    }
  } catch (err) {
    reportError(err, { tags: { area: "task-watchers", sink: "notify", taskId: args.taskId } });
  }
}

/**
 * Tells someone they were assigned a task (type task_assigned). Called from the task write paths
 * after commit, not from template/import/demo publishes. Never throws.
 */
export async function notifyTaskAssigned(
  prisma: PrismaClient,
  change: TaskChange,
  actorId: string | null,
): Promise<void> {
  try {
    let assigneeId: string | null = null;
    if (change.kind === "created") {
      assigneeId = change.task.assigneeId;
    } else if (change.kind === "updated" && change.changed.includes("assigneeId")) {
      assigneeId = change.task.assigneeId;
      if (assigneeId === change.before.assigneeId) return;
    } else {
      return;
    }
    if (assigneeId === null || assigneeId === actorId) return;

    const task = change.task;
    const workspace = await prisma.workspace.findUnique({
      where: { id: task.workspaceId },
      select: { slug: true, name: true },
    });
    if (!workspace) return;

    const project = await prisma.project.findUnique({
      where: { id: task.projectId },
      select: { name: true },
    });
    const actor =
      actorId === null
        ? null
        : await prisma.user.findUnique({ where: { id: actorId }, select: { name: true } });
    const url = taskUrl(workspace.slug, task.projectId, task.id);

    await dispatchNotification(prisma, {
      typeKey: "task_assigned",
      userId: assigneeId,
      workspaceId: task.workspaceId,
      title: `Assigned: ${task.title}`,
      body: `${actor?.name?.trim() || "Someone"} assigned you “${task.title}” in ${project?.name ?? "a project"}.`,
      data: { taskId: task.id, projectId: task.projectId, url },
      emailTemplate: {
        type: "task_assigned",
        taskTitle: task.title,
        projectName: project?.name ?? "Project",
        assignerName: actor?.name?.trim() || "A teammate",
        taskUrl: url,
      },
    });
  } catch (err) {
    reportError(err, { tags: { area: "task-assigned", sink: "notify", taskId: change.task.id } });
  }
}
