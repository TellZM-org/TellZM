import type { PrismaClient } from "@prisma/client";
import type { CreateTaskLinkInput } from "@axon/shared-types";
import { verifyTaskAccess } from "./task-access.js";

const INVERSE_MAP: Record<string, string | undefined> = {
  BLOCKS: "BLOCKED_BY",
  BLOCKED_BY: "BLOCKS",
  DUPLICATES: "DUPLICATES",
};

export async function createLink(
  prisma: PrismaClient,
  userId: string,
  sourceTaskId: string,
  data: CreateTaskLinkInput,
) {
  if (sourceTaskId === data.targetTaskId) {
    return { error: "BAD_REQUEST" as const, message: "Cannot link a task to itself" };
  }

  const sourceAccess = await verifyTaskAccess(prisma, sourceTaskId, userId);
  if (!sourceAccess) return { error: "NOT_FOUND" as const, message: "Source task not found" };

  const targetAccess = await verifyTaskAccess(prisma, data.targetTaskId, userId);
  if (!targetAccess) return { error: "NOT_FOUND" as const, message: "Target task not found" };

  try {
    const link = await prisma.taskLink.create({
      data: {
        sourceTaskId,
        targetTaskId: data.targetTaskId,
        linkType: data.linkType,
      },
    });

    // Create inverse if applicable
    const inverseType = INVERSE_MAP[data.linkType];
    if (inverseType) {
      await prisma.taskLink.create({
        data: {
          sourceTaskId: data.targetTaskId,
          targetTaskId: sourceTaskId,
          linkType: inverseType as typeof data.linkType,
        },
      }).catch(() => {
        // Inverse might already exist — ignore
      });
    }

    return { data: link };
  } catch (err) {
    if (err instanceof Error && err.message.includes("Unique constraint")) {
      return { error: "CONFLICT" as const, message: "Link already exists" };
    }
    throw err;
  }
}

export async function deleteLink(
  prisma: PrismaClient,
  userId: string,
  linkId: string,
  expectedTaskId?: string,
) {
  const link = await prisma.taskLink.findUnique({ where: { id: linkId } });
  if (!link || (expectedTaskId && link.sourceTaskId !== expectedTaskId && link.targetTaskId !== expectedTaskId)) {
    return { error: "NOT_FOUND" as const, message: "Link not found" };
  }

  const access = await verifyTaskAccess(prisma, link.sourceTaskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Link not found" };

  await prisma.taskLink.delete({ where: { id: linkId } });
  return { data: { deleted: true } };
}

export async function getLinksForTask(prisma: PrismaClient, taskId: string, userId: string) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return null;

  const [outgoing, incoming] = await Promise.all([
    prisma.taskLink.findMany({
      where: { sourceTaskId: taskId },
      include: { target: { select: { id: true, title: true } } },
    }),
    prisma.taskLink.findMany({
      where: { targetTaskId: taskId },
      include: { source: { select: { id: true, title: true } } },
    }),
  ]);

  return { outgoing, incoming };
}
