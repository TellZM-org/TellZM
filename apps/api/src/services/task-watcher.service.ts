import type { PrismaClient } from "@prisma/client";
import { CANNOT_SEE_TASK, taskPath } from "@axon/shared-types";
import { checkPermission } from "./permission-check.js";
import { openTask, whoCanOpen } from "./project-access/index.js";
import { dispatchNotification } from "./notification-dispatcher.service.js";
import type { TaskChange, TaskSnapshot } from "./task-events.js";
import { emitAboutTask } from "./task-live.js";
import { reportError } from "../lib/instrument.js";
import { appUrl } from "../lib/public-urls.js";

// Minimal task watchers (spec 080, T120, research R17 D1). A watcher follows a task: the watch
// is a row in TaskWatcher, and the people who watch a task hear of its status and assignee changes
// and its new comments (task.watched_update), except the person who made the change.
//
// Access (contracts/api.md "Task watchers"):
//   - list, and watch for yourself: you must see the task, through its project or an assignment (spec 086).
//   - watch someone else, or unwatch someone else: the task must be visible to you and you need
//     edit access to it (not a GUEST, and the project's EDIT level).
//   - the person added must be an active member who can see the task; otherwise the answer is CANNOT_SEE_TASK.
// A task that is in the trash, or one the caller cannot see, answers NOT_FOUND, the same as a missing task.

export type TaskWatcherDTO = { userId: string; name: string | null; createdAt: Date };

export type WatcherFailure = {
  error: "NOT_FOUND" | "FORBIDDEN" | typeof CANNOT_SEE_TASK;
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

/** Edit access, as the task writes check it: not a GUEST, and the project's EDIT level. */
async function canEdit(prisma: PrismaClient, access: Access, userId: string): Promise<boolean> {
  if (access.member.role === "GUEST") return false;
  return checkPermission(prisma, userId, access.task.workspaceId, "PROJECT", "EDIT", access.task.projectId);
}

/**
 * The socket event for a watcher change. It goes out as `task:updated` carrying the full list of
 * watcher ids, so the open task panels can refresh. Never throws.
 */
async function publishWatchers(prisma: PrismaClient, task: TaskRef, opts: WatcherOptions): Promise<void> {
  try {
    const rows = await prisma.taskWatcher.findMany({ where: { taskId: task.id }, select: { userId: true } });
    const payload = { taskId: task.id, changes: { watcherIds: rows.map((row) => row.userId) } };
    await emitAboutTask(prisma, task.id, "task:updated", payload, opts.senderSocketId);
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
  const access = await openTask(prisma, taskId, userId, "read");
  if ("error" in access) return access;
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
  const access = await openTask(prisma, taskId, actorId, "read");
  if ("error" in access) return access;

  if (userId !== actorId) {
    if (!(await canEdit(prisma, access, actorId))) return { error: "FORBIDDEN", message: "Insufficient permissions" };
    if (!(await whoCanOpen(prisma, access.task.workspaceId, [userId], { taskId })).has(userId)) {
      return { error: CANNOT_SEE_TASK, message: "That person cannot see this task" };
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
 * Removes a watcher. The task must be visible to you; for someone else you also need edit access. Removing a watch that is not there is not an error.
 */
export async function unwatchTask(
  prisma: PrismaClient,
  taskId: string,
  actorId: string,
  userId: string,
  opts: WatcherOptions = {},
): Promise<{ data: { deleted: true } } | WatcherFailure> {
  // Your own watch can also be taken off a task in the trash.
  const access = await openTask(prisma, taskId, actorId, "read", userId === actorId ? { withDeleted: true } : {});
  if ("error" in access) return access;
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

/** The absolute link to a task, for everybody who can open it (`taskPath`). */
export function taskUrl(workspaceSlug: string, taskId: string): string {
  return `${appUrl()}${taskPath(workspaceSlug, taskId)}`;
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
    const seeing = await whoCanOpen(prisma, task.workspaceId, watchers.map((watcher) => watcher.userId), { taskId: task.id });
    if (seeing.size === 0) return;

    const sentences = await sentencesFor(prisma, args.changes);
    const workspace = await prisma.workspace.findUnique({ where: { id: task.workspaceId }, select: { slug: true } });
    if (!workspace) return;
    const url = taskUrl(workspace.slug, task.id);
    for (const watcherId of seeing) {
      try {
        let sentenceIdx = 0;
        const watcherSentences: string[] = [];
        for (const change of args.changes) {
          const sentence = sentences[sentenceIdx++] ?? "";
          if (change.kind === "assignee" && change.toUserId === watcherId) continue;
          if (sentence) watcherSentences.push(sentence);
        }
        if (watcherSentences.length === 0) continue;
        await dispatchNotification(prisma, {
          typeKey: "task.watched_update",
          userId: watcherId,
          workspaceId: task.workspaceId,
          about: { workspaceId: task.workspaceId, projectId: task.projectId, taskId: task.id },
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
    const url = taskUrl(workspace.slug, task.id);

    await dispatchNotification(prisma, {
      typeKey: "task_assigned",
      userId: assigneeId,
      workspaceId: task.workspaceId,
      about: { workspaceId: task.workspaceId, projectId: task.projectId, taskId: task.id },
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
