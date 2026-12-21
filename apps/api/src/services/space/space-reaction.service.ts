import type { PrismaClient } from "@prisma/client";

export async function toggleReaction(prisma: PrismaClient, entryId: string, userId: string, reactionType: string) {
  const existing = await prisma.spaceReaction.findFirst({ where: { entryId, userId, reactionType } });
  if (existing) {
    await prisma.spaceReaction.delete({ where: { id: existing.id } });
  } else {
    await prisma.spaceReaction.create({ data: { entryId, userId, reactionType } });
  }
  const counts = await getReactionCounts(prisma, entryId);
  return { added: !existing, counts };
}

export async function getReactionCounts(prisma: PrismaClient, entryId: string) {
  const reactions = await prisma.spaceReaction.groupBy({ by: ["reactionType"], where: { entryId }, _count: { id: true } });
  const counts: Record<string, number> = {};
  for (const r of reactions) counts[r.reactionType] = r._count.id;
  return counts;
}

export async function getUserReactions(prisma: PrismaClient, entryId: string, userId: string) {
  const reactions = await prisma.spaceReaction.findMany({ where: { entryId, userId }, select: { reactionType: true } });
  return reactions.map(r => r.reactionType);
}

export async function getReactionCountsBatch(prisma: PrismaClient, entryIds: string[]) {
  if (entryIds.length === 0) return new Map<string, Record<string, number>>();
  const reactions = await prisma.spaceReaction.groupBy({ by: ["entryId", "reactionType"], where: { entryId: { in: entryIds } }, _count: { id: true } });
  const map = new Map<string, Record<string, number>>();
  for (const r of reactions) {
    if (!map.has(r.entryId)) map.set(r.entryId, {});
    map.get(r.entryId)![r.reactionType] = r._count.id;
  }
  return map;
}
