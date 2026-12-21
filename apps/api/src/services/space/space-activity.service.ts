import type { PrismaClient } from "@prisma/client";

export async function logActivity(prisma: PrismaClient, data: { spaceId: string; actorId: string; action: string; targetEntryId?: string; metadata?: Record<string, unknown> }) {
  await prisma.spaceActivity.create({
    data: {
      spaceId: data.spaceId,
      actorId: data.actorId,
      action: data.action,
      targetEntryId: data.targetEntryId ?? null,
      metadata: data.metadata ? JSON.parse(JSON.stringify(data.metadata)) : undefined,
    },
  });
}

export async function listActivity(prisma: PrismaClient, spaceId: string, opts: { cursor?: string; limit?: number; actionType?: string }) {
  const limit = Math.min(opts.limit ?? 50, 200);
  const where: Record<string, unknown> = { spaceId };
  if (opts.actionType) where.action = opts.actionType;
  if (opts.cursor) where.createdAt = { lt: new Date(opts.cursor) };

  const items = await prisma.spaceActivity.findMany({
    where,
    include: { actor: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
  });

  const hasMore = items.length > limit;
  const page = hasMore ? items.slice(0, limit) : items;
  const nextCursor = hasMore ? page[page.length - 1]!.createdAt.toISOString() : null;

  return {
    items: page.map(a => ({
      id: a.id,
      action: a.action,
      actorName: a.actor.name ?? a.actor.email,
      actorEmail: a.actor.email,
      targetEntryId: a.targetEntryId,
      metadata: a.metadata,
      createdAt: a.createdAt.toISOString(),
    })),
    nextCursor,
  };
}
