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

export async function notifyFollowers(prisma: PrismaClient, entryId: string, excludeUserId: string, event: { type: string; title: string; spaceId: string; spaceName: string }) {
  const followers = await prisma.spaceFollow.findMany({ where: { entryId, userId: { not: excludeUserId } }, select: { userId: true } });
  if (followers.length === 0) return;
  await prisma.notification.createMany({
    data: followers.map(f => ({
      userId: f.userId,
      type: "space_entry_update",
      title: event.title,
      body: `Activity on "${event.title}" in ${event.spaceName}`,
      metadata: JSON.parse(JSON.stringify({ entryId, spaceId: event.spaceId, eventType: event.type })),
    })),
  });
}
