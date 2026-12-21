import type { PrismaClient } from "@prisma/client";

export async function castVote(prisma: PrismaClient, entryId: string, userId: string, direction: "up" | "down") {
  const existing = await prisma.spaceVote.findFirst({ where: { entryId, userId } });
  if (existing) {
    if (existing.direction === direction) {
      await prisma.spaceVote.delete({ where: { id: existing.id } });
      const score = await getVoteScore(prisma, entryId);
      return { userVote: null, score };
    }
    await prisma.spaceVote.update({ where: { id: existing.id }, data: { direction } });
  } else {
    await prisma.spaceVote.create({ data: { entryId, userId, direction } });
  }
  const score = await getVoteScore(prisma, entryId);
  return { userVote: direction, score };
}

export async function removeVote(prisma: PrismaClient, entryId: string, userId: string) {
  await prisma.spaceVote.deleteMany({ where: { entryId, userId } });
  return { score: await getVoteScore(prisma, entryId) };
}

export async function getVoteScore(prisma: PrismaClient, entryId: string): Promise<number> {
  const votes = await prisma.spaceVote.findMany({ where: { entryId }, select: { direction: true } });
  return votes.reduce((sum, v) => sum + (v.direction === "up" ? 1 : -1), 0);
}

export async function getUserVote(prisma: PrismaClient, entryId: string, userId: string): Promise<string | null> {
  const vote = await prisma.spaceVote.findFirst({ where: { entryId, userId }, select: { direction: true } });
  return vote?.direction ?? null;
}

export async function getScoresBatch(prisma: PrismaClient, entryIds: string[]): Promise<Map<string, number>> {
  if (entryIds.length === 0) return new Map();
  const votes = await prisma.spaceVote.findMany({ where: { entryId: { in: entryIds } }, select: { entryId: true, direction: true } });
  const map = new Map<string, number>();
  for (const v of votes) map.set(v.entryId, (map.get(v.entryId) ?? 0) + (v.direction === "up" ? 1 : -1));
  return map;
}
