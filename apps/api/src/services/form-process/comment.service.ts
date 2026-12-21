/**
 * FormProcess instance comments (spec 078 T041: moved inline Prisma out of the
 * route handler; authorisation itself is carried by the route plugin's
 * workspaceGuard — see routes/form-process.route.ts).
 *
 * Spec 078 review R2: parentCommentId arrives in the request BODY, invisible
 * to the route-level workspaceGuard — so the service checks it here: the
 * parent must be a comment on the SAME instance, otherwise the caller gets
 * the same NOT_FOUND a missing comment id gets.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";

export async function addInstanceComment(
  prisma: PrismaClient,
  input: {
    instanceId: string;
    nodeRef?: string;
    authorId: string;
    content: Prisma.InputJsonValue;
    parentCommentId?: string;
  },
): Promise<ServiceResult<{ id: string }>> {
  if (input.parentCommentId) {
    const parent = await prisma.formProcessComment.findFirst({
      where: { id: input.parentCommentId, instanceId: input.instanceId },
      select: { id: true },
    });
    if (!parent) return { error: "NOT_FOUND", message: "Not found" };
  }
  const comment = await prisma.formProcessComment.create({
    data: {
      instanceId: input.instanceId,
      nodeRef: input.nodeRef,
      authorId: input.authorId,
      content: input.content,
      parentCommentId: input.parentCommentId,
    },
    select: { id: true },
  });
  return { data: { id: comment.id } };
}
