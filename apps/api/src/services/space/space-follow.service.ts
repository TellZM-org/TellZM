import type { PrismaClient } from "@prisma/client";

export async function toggleFollow(prisma: PrismaClient, entryId: string, userId: string) {
  const existing = await prisma.spaceFollow.findFirst({ where: { entryId, userId } });
  if (existing) {
    await prisma.spaceFollow.delete({ where: { id: existing.id } });
    return { following: false };
  }
  await prisma.spaceFollow.create({ data: { entryId, userId } });
  return { following: true };
}

export async function autoFollow(prisma: PrismaClient, entryId: string, userId: string) {
  const existing = await prisma.spaceFollow.findFirst({ where: { entryId, userId } });
  if (!existing) await prisma.spaceFollow.create({ data: { entryId, userId } });
}

export async function isFollowing(prisma: PrismaClient, entryId: string, userId: string): Promise<boolean> {
  const count = await prisma.spaceFollow.count({ where: { entryId, userId } });
  return count > 0;
}

export async function getFollowerCount(prisma: PrismaClient, entryId: string): Promise<number> {
  return prisma.spaceFollow.count({ where: { entryId } });
}
