import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";

// ─── Toggle Subscription ───────────────────────────────────────

export async function toggleSubscription(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
): Promise<ServiceResult<{ subscribed: boolean }>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const existing = await prisma.pageSubscription.findUnique({
    where: { pageId_userId: { pageId, userId } },
  });

  if (existing) {
    await prisma.pageSubscription.delete({ where: { id: existing.id } });
    return { data: { subscribed: false } };
  }

  await prisma.pageSubscription.create({ data: { pageId, userId } });
  return { data: { subscribed: true } };
}

// ─── Is Subscribed ─────────────────────────────────────────────

export async function isSubscribed(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
): Promise<ServiceResult<{ subscribed: boolean }>> {
  const sub = await prisma.pageSubscription.findUnique({
    where: { pageId_userId: { pageId, userId } },
  });
  return { data: { subscribed: !!sub } };
}

// ─── Notify Subscribers ────────────────────────────────────────

export async function notifySubscribers(
  prisma: PrismaClient,
  pageId: string,
  excludeUserId: string,
  event: { type: string; title: string; body?: string; data?: Record<string, unknown> },
): Promise<{ notified: number }> {
  const subs = await prisma.pageSubscription.findMany({
    where: { pageId, userId: { not: excludeUserId } },
    select: { userId: true },
  });

  if (subs.length === 0) return { notified: 0 };

  await prisma.notification.createMany({
    data: subs.map(s => ({
      userId: s.userId,
      type: event.type,
      title: event.title,
      body: event.body ?? null,
      data: (event.data ?? { pageId }) as Prisma.InputJsonValue,
    })),
  });

  return { notified: subs.length };
}
