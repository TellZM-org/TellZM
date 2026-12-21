import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PageCommentDTO } from "@axon/shared-types";

const COMMENT_INCLUDE = {
  author: { select: { name: true, avatarUrl: true } },
} satisfies Prisma.PageCommentInclude;

type CommentRow = Prisma.PageCommentGetPayload<{ include: typeof COMMENT_INCLUDE }>;

function commentToDTO(row: CommentRow): PageCommentDTO {
  return {
    id: row.id,
    pageId: row.pageId,
    blockId: row.blockId,
    authorId: row.authorId,
    authorName: row.author.name ?? undefined,
    authorAvatarUrl: row.author.avatarUrl ?? undefined,
    content: row.content,
    parentCommentId: row.parentCommentId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

// ─── List Comments ──────────────────────────────────────────

export async function listComments(
  prisma: PrismaClient,
  pageId: string,
): Promise<ServiceResult<PageCommentDTO[]>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const comments = await prisma.pageComment.findMany({
    where: { pageId, deletedAt: null },
    include: COMMENT_INCLUDE,
    orderBy: { createdAt: "asc" },
  });

  // Build threaded structure
  const topLevel: PageCommentDTO[] = [];
  const replyMap = new Map<string, PageCommentDTO[]>();

  for (const c of comments) {
    const dto = commentToDTO(c);
    if (!c.parentCommentId) {
      dto.replies = [];
      topLevel.push(dto);
    } else {
      if (!replyMap.has(c.parentCommentId)) replyMap.set(c.parentCommentId, []);
      replyMap.get(c.parentCommentId)!.push(dto);
    }
  }

  for (const parent of topLevel) {
    parent.replies = replyMap.get(parent.id) ?? [];
  }

  return { data: topLevel };
}

// ─── Add Comment ────────────────────────────────────────────

export async function addComment(
  prisma: PrismaClient,
  input: {
    pageId: string;
    blockId?: string | null;
    authorId: string;
    content: unknown;
    parentCommentId?: string | null;
  },
): Promise<ServiceResult<PageCommentDTO>> {
  const page = await prisma.page.findFirst({ where: { id: input.pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  if (input.parentCommentId) {
    const parent = await prisma.pageComment.findFirst({
      where: { id: input.parentCommentId, pageId: input.pageId, deletedAt: null },
    });
    if (!parent) return { error: "NOT_FOUND", message: "Parent comment not found" };
  }

  const comment = await prisma.pageComment.create({
    data: {
      pageId: input.pageId,
      blockId: input.blockId ?? null,
      authorId: input.authorId,
      content: input.content as Prisma.InputJsonValue,
      parentCommentId: input.parentCommentId ?? null,
    },
    include: COMMENT_INCLUDE,
  });

  return { data: commentToDTO(comment) };
}

// ─── Delete Comment ─────────────────────────────────────────

export async function deleteComment(
  prisma: PrismaClient,
  commentId: string,
  userId: string,
): Promise<ServiceResult<{ commentId: string }>> {
  const comment = await prisma.pageComment.findFirst({
    where: { id: commentId, deletedAt: null },
  });
  if (!comment) return { error: "NOT_FOUND", message: "Comment not found" };
  if (comment.authorId !== userId) {
    return { error: "FORBIDDEN", message: "Only the author can delete this comment" };
  }

  await prisma.pageComment.update({
    where: { id: commentId },
    data: { deletedAt: new Date() },
  });

  return { data: { commentId } };
}
