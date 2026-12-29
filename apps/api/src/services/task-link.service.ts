import type { PrismaClient, TaskLink } from "@prisma/client";
import type { CreateTaskLinkInput } from "@axon/shared-types";
import { asMissing, canOpen, getProjectAccess, openTask } from "./project-access/index.js";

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

  const sourceAccess = await openTask(prisma, sourceTaskId, userId, "edit_tasks");
  if ("error" in sourceAccess) return asMissing(sourceAccess, "Source task not found");

  const targetAccess = await openTask(prisma, data.targetTaskId, userId, "take_part");
  if ("error" in targetAccess) return asMissing(targetAccess, "Target task not found");
  if (targetAccess.task.workspaceId !== sourceAccess.task.workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Target task not found" };
  }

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

/** Removes a link of `taskId`. The task at its other end may be closed to the person. */
export async function deleteLink(prisma: PrismaClient, userId: string, linkId: string, taskId: string) {
  const link = await prisma.taskLink.findFirst({
    where: { id: linkId, OR: [{ sourceTaskId: taskId }, { targetTaskId: taskId }] },
  });
  if (!link) return { error: "NOT_FOUND" as const, message: "Link not found" };

  const access = await openTask(prisma, taskId, userId, "edit_tasks");
  if ("error" in access) return asMissing(access, "Link not found");

  await prisma.taskLink.delete({ where: { id: linkId } });
  return { data: { deleted: true } };
}

export async function getLinksForTask(prisma: PrismaClient, taskId: string, userId: string) {
  const access = await openTask(prisma, taskId, userId, "read");
  if ("error" in access) return null;
  return linksOf(prisma, access.task, userId);
}

const OTHER_END = { select: { id: true, title: true, projectId: true, workspaceId: true } } as const;
type OtherEnd = { id: string; title: string; projectId: string; workspaceId: string };

/** The links of a task the person has opened. A link to a task that is closed to them stays, without saying to which. */
export async function linksOf(prisma: PrismaClient, task: { id: string; workspaceId: string }, userId: string) {
  const [outgoing, incoming] = await Promise.all([
    prisma.taskLink.findMany({ where: { sourceTaskId: task.id }, include: { target: OTHER_END } }),
    prisma.taskLink.findMany({ where: { targetTaskId: task.id }, include: { source: OTHER_END } }),
  ]);
  if (outgoing.length + incoming.length === 0) return { outgoing: [], incoming: [] };

  const access = await getProjectAccess(prisma, userId, task.workspaceId);
  const isOpen = (end: OtherEnd) =>
    end.workspaceId === access.workspaceId && canOpen(access, { projectId: end.projectId, taskId: end.id });
  return {
    outgoing: outgoing.map((link) =>
      isOpen(link.target) ? { ...link, target: { id: link.target.id, title: link.target.title } } : closedLink(link)),
    incoming: incoming.map((link) =>
      isOpen(link.source) ? { ...link, source: { id: link.source.id, title: link.source.title } } : closedLink(link)),
  };
}

function closedLink({ id, linkType, createdAt }: TaskLink) {
  return { id, linkType, createdAt, closed: true as const };
}
