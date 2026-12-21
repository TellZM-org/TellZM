import { randomUUID } from "node:crypto";
import type { PrismaClient, Prisma } from "@prisma/client";
import { verifyTaskAccess } from "./task-access.js";
import { notifyTaskWatchers } from "./task-watcher.service.js";
import { notifyNewMentionsOnCommentEdit, notifyTaskCommentMentions } from "./comment-mention.service.js";
import { publishTaskCommentEvent } from "./task-events.js";
import { publishWorkflowEvents } from "./workflow/events.js";
import type { ActionSource } from "../lib/workflow/actions/registry.js";
import { mentionedUserIdsOf } from "./comment-body.js";

/**
 * Who made a comment, when a workflow action made it (spec 080, R6). No source means a person or an
 * assistant wrote it, and the activity row is unchanged.
 */
export type CommentWriteOptions = {
  source?: ActionSource;
  senderSocketId?: string;
};

const COMMENT_INCLUDE = {
  author: { select: { id: true, name: true, email: true, avatarUrl: true } },
} satisfies Prisma.CommentInclude;

export async function listComments(prisma: PrismaClient, taskId: string, userId: string) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };

  const comments = await prisma.comment.findMany({
    where: { taskId },
    orderBy: { createdAt: "asc" },
    include: COMMENT_INCLUDE,
  });

  return { data: comments };
}

export async function createComment(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  body: Prisma.InputJsonValue,
  opts: CommentWriteOptions = {},
) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  const comment = await prisma.comment.create({
    data: { taskId, authorId: userId, body },
    include: COMMENT_INCLUDE,
  });

  await prisma.activityLog.create({
    data: {
      taskId,
      actorId: userId,
      type: "commented",
      after: { commentId: comment.id },
      ...(opts.source ? { workflowId: opts.source.workflowId } : {}),
    },
  }).catch(() => {});

  // comment.added (spec 080, T115): the comment is committed. The task is the item, its project the scope.
  await publishWorkflowEvents(prisma, [{
    eventId: randomUUID(),
    type: "comment.added",
    workspaceId: access.task.workspaceId,
    projectId: access.task.projectId,
    actorId: userId,
    item: { kind: "task", id: taskId },
    data: { commentId: comment.id, mentionedUserIds: mentionedUserIdsOf(body) },
  }], opts.source?.origin);

  // The watchers of the task hear of the comment, not its author (T120). After the commit; never fails the write.
  const mentioned = await notifyTaskCommentMentions(prisma, { taskId, actorId: userId, commentId: comment.id, body });
  await notifyTaskWatchers(prisma, { taskId, actorId: userId, changes: [{ kind: "comment" }], except: mentioned });
  publishTaskCommentEvent(
    { taskId, workspaceId: access.task.workspaceId },
    { commentId: comment.id, action: "added" },
    opts.senderSocketId,
  );

  return { data: comment };
}

export async function updateComment(
  prisma: PrismaClient,
  commentId: string,
  userId: string,
  body: Prisma.InputJsonValue,
  opts: CommentWriteOptions = {},
) {
  const comment = await prisma.comment.findUnique({ where: { id: commentId } });
  if (!comment) return { error: "NOT_FOUND" as const, message: "Comment not found" };
  // The author shortcut (spec 078 R5) applies only to an ACTIVE member of the
  // task's LIVE workspace. A deactivated member — or anyone the task's
  // workspace cannot see — gets the same answer a missing comment gets.
  const access = await verifyTaskAccess(prisma, comment.taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Comment not found" };
  if (comment.authorId !== userId) return { error: "FORBIDDEN" as const, message: "Can only edit your own comments" };

  const updated = await prisma.comment.update({
    where: { id: commentId },
    data: { body, isEdited: true },
    include: COMMENT_INCLUDE,
  });

  await prisma.activityLog.create({
    data: { taskId: comment.taskId, actorId: userId, type: "comment_edited", after: { commentId } },
  }).catch(() => {});

  await notifyNewMentionsOnCommentEdit(prisma, {
    taskId: comment.taskId,
    actorId: userId,
    commentId,
    previousBody: comment.body,
    body,
  });
  publishTaskCommentEvent(
    { taskId: comment.taskId, workspaceId: access.task.workspaceId },
    { commentId, action: "updated" },
    opts.senderSocketId,
  );

  return { data: updated };
}

export async function deleteComment(
  prisma: PrismaClient,
  commentId: string,
  userId: string,
  opts: CommentWriteOptions = {},
) {
  const comment = await prisma.comment.findUnique({ where: { id: commentId } });
  if (!comment) return { error: "NOT_FOUND" as const, message: "Comment not found" };
  // Same active-membership floor as updateComment (spec 078 R5).
  const access = await verifyTaskAccess(prisma, comment.taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Comment not found" };
  if (comment.authorId !== userId) return { error: "FORBIDDEN" as const, message: "Can only delete your own comments" };

  await prisma.comment.delete({ where: { id: commentId } });
  await prisma.activityLog.create({
    data: { taskId: comment.taskId, actorId: userId, type: "comment_deleted", before: { commentId } },
  }).catch(() => {});
  publishTaskCommentEvent(
    { taskId: comment.taskId, workspaceId: access.task.workspaceId },
    { commentId, action: "deleted" },
    opts.senderSocketId,
  );
  return { data: { deleted: true } };
}
