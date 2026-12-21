import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { SpaceCommentDTO } from "@axon/shared-types";
import { checkSpaceAccess } from "./space-role.service.js";

function commentFromDb(row: {
  id: string;
  entryId: string;
  authorId: string;
  content: unknown;
  parentCommentId: string | null;
  createdAt: Date;
  author: { name: string | null; email: string };
}): SpaceCommentDTO {
  return {
    id: row.id,
    entryId: row.entryId,
    authorId: row.authorId,
    authorName: row.author.name,
    authorEmail: row.author.email,
    content: row.content,
    parentCommentId: row.parentCommentId,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Plain text of a comment, whichever storage shape it uses. */
export function commentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && "text" in content) {
    const t = (content as { text: unknown }).text;
    if (typeof t === "string") return t;
  }
  return "";
}

export async function addComment(
  prisma: PrismaClient,
  input: {
    entryId: string;
    authorId: string;
    content: unknown;
    parentCommentId?: string;
    mentionedUserIds?: string[];
  },
): Promise<ServiceResult<SpaceCommentDTO & { mentionedUserIds: string[] }>> {
  // Verify entry exists
  const entry = await prisma.baseRecord.findFirst({
    where: { id: input.entryId, deletedAt: null },
    select: { id: true, table: { select: { workspaceId: true } } },
  });
  if (!entry) return { error: "NOT_FOUND", message: "Entry not found" };

  // If parentCommentId is provided, validate it
  if (input.parentCommentId) {
    const parent = await prisma.spaceComment.findFirst({
      where: { id: input.parentCommentId, entryId: input.entryId, deletedAt: null },
    });
    if (!parent) return { error: "NOT_FOUND", message: "Parent comment not found" };
  }

  // Keep only mentions that are real, active members of this workspace —
  // a client can't make us notify (or name-drop) someone outside it.
  const requested = Array.from(new Set(input.mentionedUserIds ?? [])).slice(0, 50);
  const mentions: Array<{ userId: string; name: string }> = [];
  if (requested.length > 0) {
    const members = await prisma.workspaceMember.findMany({
      where: {
        workspaceId: entry.table.workspaceId,
        userId: { in: requested },
        isActive: true,
      },
      select: { user: { select: { id: true, name: true, email: true } } },
    });
    for (const m of members) {
      mentions.push({ userId: m.user.id, name: m.user.name ?? m.user.email });
    }
  }

  // Comments used to be stored as a bare string. Keep writing that shape when
  // there are no mentions so nothing downstream has to change, and use the
  // richer object form only when there is something extra to carry.
  const text = commentText(input.content);
  const storedContent: unknown =
    mentions.length > 0 ? { text, mentions } : input.content;

  const comment = await prisma.spaceComment.create({
    data: {
      entryId: input.entryId,
      authorId: input.authorId,
      content: storedContent as object,
      parentCommentId: input.parentCommentId ?? null,
    },
    include: { author: { select: { name: true, email: true } } },
  });

  return {
    data: {
      ...commentFromDb(comment),
      mentionedUserIds: mentions.map((m) => m.userId),
    },
  };
}

export async function listComments(
  prisma: PrismaClient,
  entryId: string,
): Promise<ServiceResult<SpaceCommentDTO[]>> {
  const comments = await prisma.spaceComment.findMany({
    where: { entryId, deletedAt: null },
    include: { author: { select: { name: true, email: true } } },
    // Ascending, deliberately: replies are grouped from this same result, and a
    // thread must read in the order it was written. Only the top-level list is
    // reversed below, so newest discussions surface first without turning each
    // individual conversation backwards.
    orderBy: { createdAt: "asc" },
  });

  // Build threaded structure
  const topLevel: SpaceCommentDTO[] = [];
  const replyMap = new Map<string, SpaceCommentDTO[]>();

  for (const c of comments) {
    const dto = commentFromDb(c);
    if (!c.parentCommentId) {
      dto.replies = [];
      topLevel.push(dto);
    } else {
      if (!replyMap.has(c.parentCommentId)) replyMap.set(c.parentCommentId, []);
      replyMap.get(c.parentCommentId)!.push(dto);
    }
  }

  // Attach replies to their parents
  for (const parent of topLevel) {
    parent.replies = replyMap.get(parent.id) ?? [];
  }

  // Newest comment first. Replies inside each thread stay chronological.
  topLevel.reverse();

  return { data: topLevel };
}

export async function deleteComment(
  prisma: PrismaClient,
  commentId: string,
  userId: string,
): Promise<ServiceResult<{ commentId: string }>> {
  const comment = await prisma.spaceComment.findFirst({
    where: { id: commentId, deletedAt: null },
    include: { entry: { select: { tableId: true } } },
  });
  if (!comment) return { error: "NOT_FOUND", message: "Comment not found" };

  // Check if user is author
  if (comment.authorId !== userId) {
    // Check if user is a space manager
    const space = await prisma.space.findFirst({
      where: { tableId: comment.entry.tableId, deletedAt: null },
    });
    if (!space) return { error: "NOT_FOUND", message: "Space not found" };

    const hasAccess = await checkSpaceAccess(prisma, space.id, userId, "manager");
    if (!hasAccess) return { error: "FORBIDDEN", message: "Only the author or a manager can delete this comment" };
  }

  await prisma.spaceComment.update({
    where: { id: commentId },
    data: { deletedAt: new Date() },
  });

  return { data: { commentId } };
}

/**
 * Edit a comment's content.
 *
 * Author-only, deliberately narrower than deleteComment. A manager can delete
 * a comment — that is moderation, and the removal is visible. Letting a manager
 * rewrite someone else's words is a different thing entirely: the comment would
 * still carry the original author's name. So managers moderate by deleting,
 * never by editing.
 *
 * `updatedAt` moves automatically (@updatedAt), which is what lets the UI mark
 * a comment as edited by comparing it against createdAt.
 */
export async function updateComment(
  prisma: PrismaClient,
  commentId: string,
  userId: string,
  content: unknown,
): Promise<ServiceResult<{ commentId: string }>> {
  if (content === null || content === undefined || (typeof content === "string" && content.trim() === "")) {
    return { error: "VALIDATION", message: "Comment content can't be empty" };
  }

  const comment = await prisma.spaceComment.findFirst({
    where: { id: commentId, deletedAt: null },
    select: { id: true, authorId: true },
  });
  if (!comment) return { error: "NOT_FOUND", message: "Comment not found" };

  if (comment.authorId !== userId) {
    return { error: "FORBIDDEN", message: "Only the author can edit this comment" };
  }

  await prisma.spaceComment.update({
    where: { id: commentId },
    data: { content: content as Prisma.InputJsonValue },
  });

  return { data: { commentId } };
}
