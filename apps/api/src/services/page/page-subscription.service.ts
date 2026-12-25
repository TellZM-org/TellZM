import type { PrismaClient } from "@prisma/client";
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
