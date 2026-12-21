import type { PrismaClient } from "@prisma/client";

/** Which of these people are active members of the workspace now. */
export async function activeWorkspaceMemberIds(
  prisma: PrismaClient,
  workspaceId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId, userId: { in: [...userIds] }, isActive: true, user: { deletedAt: null } },
    select: { userId: true },
  });
  return new Set(members.map(({ userId }) => userId));
}

export async function isActiveWorkspaceMember(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  return (await activeWorkspaceMemberIds(prisma, workspaceId, [userId])).has(userId);
}
