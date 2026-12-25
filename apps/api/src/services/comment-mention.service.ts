import type { PrismaClient } from "@prisma/client";
import { whoCanOpen } from "./project-access/index.js";
import { dispatchNotification } from "./notification-dispatcher.service.js";
import { taskUrl } from "./task-watcher.service.js";
import { reportError } from "../lib/instrument.js";
import { commentExcerptOf, mentionedUserIdsOf } from "./comment-body.js";

/** What became of the mentions in a comment. `notTold`: members of the workspace who cannot open the task. */
export type MentionResult = { told: string[]; notTold: { id: string; name: string | null }[] };
const NOBODY: MentionResult = { told: [], notTold: [] };

async function mentionTargets(
  prisma: PrismaClient,
  task: { id: string; workspaceId: string },
  actorId: string,
  rawMentionIds: string[],
): Promise<MentionResult> {
  const requested = Array.from(new Set(rawMentionIds)).filter((id) => id !== actorId).slice(0, 50);
  if (requested.length === 0) return NOBODY;

  const seeing = await whoCanOpen(prisma, task.workspaceId, requested, { taskId: task.id });
  const others = requested.filter((userId) => !seeing.has(userId));
  // Someone who is not in the workspace is not named: the id can be made up.
  const members = others.length === 0 ? [] : await prisma.workspaceMember.findMany({
    where: { workspaceId: task.workspaceId, isActive: true, userId: { in: others } },
    select: { user: { select: { id: true, name: true } } },
  });
  return { told: requested.filter((userId) => seeing.has(userId)), notTold: members.map((member) => member.user) };
}

/** Notifies the people a task comment mentions, and returns who was told and who was not. Never throws. */
export async function notifyTaskCommentMentions(
  prisma: PrismaClient,
  input: {
    taskId: string;
    actorId: string;
    commentId: string;
    body: unknown;
    mentionedUserIds?: string[];
  },
): Promise<MentionResult> {
  try {
    const task = await prisma.task.findUnique({
      where: { id: input.taskId },
      select: { id: true, title: true, workspaceId: true, projectId: true, deletedAt: true },
    });
    if (!task || task.deletedAt) return NOBODY;

    const mentionIds = input.mentionedUserIds ?? mentionedUserIdsOf(input.body);
    const result = await mentionTargets(prisma, task, input.actorId, mentionIds);
    if (result.told.length === 0) return result;

    const workspace = await prisma.workspace.findUnique({
      where: { id: task.workspaceId },
      select: { slug: true },
    });
    if (!workspace) return NOBODY;

    const actor = await prisma.user.findUnique({
      where: { id: input.actorId },
      select: { name: true },
    });
    const who = actor?.name?.trim() || "Someone";
    const excerpt = commentExcerptOf(input.body);
    const url = taskUrl(workspace.slug, task.id);

    for (const userId of result.told) {
      try {
        await dispatchNotification(prisma, {
          typeKey: "comment_mention",
          userId,
          workspaceId: task.workspaceId,
          about: { workspaceId: task.workspaceId, projectId: task.projectId, taskId: task.id },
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
    return result;
  } catch (err) {
    reportError(err, { tags: { area: "comment-mention", sink: "notify", taskId: input.taskId } });
  }
  return NOBODY;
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
): Promise<MentionResult> {
  const before = new Set(mentionedUserIdsOf(input.previousBody));
  const after = mentionedUserIdsOf(input.body);
  const newly = after.filter((id) => !before.has(id));
  if (newly.length === 0) return NOBODY;
  return notifyTaskCommentMentions(prisma, {
    taskId: input.taskId,
    actorId: input.actorId,
    commentId: input.commentId,
    body: input.body,
    mentionedUserIds: newly,
  });
}
