import type { PrismaClient } from "@prisma/client";
import { getAccessibleProjectIds } from "./permission-check.js";
import { dispatchNotification } from "./notification-dispatcher.service.js";
import { taskUrl } from "./task-watcher.service.js";
import { reportError } from "../lib/instrument.js";
import { commentExcerptOf, mentionedUserIdsOf } from "./comment-body.js";

async function mentionTargets(
  prisma: PrismaClient,
  task: { id: string; workspaceId: string; projectId: string; title: string },
  actorId: string,
  rawMentionIds: string[],
): Promise<string[]> {
  const requested = Array.from(new Set(rawMentionIds)).filter((id) => id !== actorId).slice(0, 50);
  if (requested.length === 0) return [];

  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId: task.workspaceId, userId: { in: requested }, isActive: true },
    select: { userId: true },
  });
  const active = new Set(members.map((m) => m.userId));

  const out: string[] = [];
  for (const userId of requested) {
    if (!active.has(userId)) continue;
    const canSee = await getAccessibleProjectIds(prisma, userId, task.workspaceId);
    if (canSee.includes(task.projectId)) out.push(userId);
  }
  return out;
}

/** Notifies the people a task comment mentions, and returns who they are. Never throws. */
export async function notifyTaskCommentMentions(
  prisma: PrismaClient,
  input: {
    taskId: string;
    actorId: string;
    commentId: string;
    body: unknown;
    mentionedUserIds?: string[];
  },
): Promise<string[]> {
  try {
    const task = await prisma.task.findUnique({
      where: { id: input.taskId },
      select: { id: true, title: true, workspaceId: true, projectId: true, deletedAt: true },
    });
    if (!task || task.deletedAt) return [];

    const mentionIds = input.mentionedUserIds ?? mentionedUserIdsOf(input.body);
    const targets = await mentionTargets(prisma, task, input.actorId, mentionIds);
    if (targets.length === 0) return [];

    const workspace = await prisma.workspace.findUnique({
      where: { id: task.workspaceId },
      select: { slug: true },
    });
    if (!workspace) return [];

    const actor = await prisma.user.findUnique({
      where: { id: input.actorId },
      select: { name: true },
    });
    const who = actor?.name?.trim() || "Someone";
    const excerpt = commentExcerptOf(input.body);
    const url = taskUrl(workspace.slug, task.projectId, task.id);

    for (const userId of targets) {
      try {
        await dispatchNotification(prisma, {
          typeKey: "comment_mention",
          userId,
          workspaceId: task.workspaceId,
          title: `${who} mentioned you on “${task.title}”`,
          body: excerpt || "You were mentioned in a comment.",
          data: { taskId: task.id, projectId: task.projectId, commentId: input.commentId, url },
          emailTemplate: {
            type: "comment_mention",
            commenterName: who,
            commentExcerpt: excerpt || "You were mentioned in a comment.",
            taskTitle: task.title,
            taskUrl: url,
          },
        });
      } catch (err) {
        reportError(err, {
          tags: { area: "comment-mention", sink: "notify", taskId: task.id, userId },
        });
      }
    }
    return targets;
  } catch (err) {
    reportError(err, { tags: { area: "comment-mention", sink: "notify", taskId: input.taskId } });
  }
  return [];
}

/** On edit, notify only people newly mentioned compared to the previous body. */
export async function notifyNewMentionsOnCommentEdit(
  prisma: PrismaClient,
  input: {
    taskId: string;
    actorId: string;
    commentId: string;
    previousBody: unknown;
    body: unknown;
  },
): Promise<void> {
  const before = new Set(mentionedUserIdsOf(input.previousBody));
  const after = mentionedUserIdsOf(input.body);
  const newly = after.filter((id) => !before.has(id));
  if (newly.length === 0) return;
  await notifyTaskCommentMentions(prisma, {
    taskId: input.taskId,
    actorId: input.actorId,
    commentId: input.commentId,
    body: input.body,
    mentionedUserIds: newly,
  });
}
