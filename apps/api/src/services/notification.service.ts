import type { PrismaClient, Prisma } from "@prisma/client";

export async function getNotifications(
  prisma: PrismaClient,
  userId: string,
  options: { unreadOnly?: boolean; limit?: number; cursor?: string },
) {
  const { unreadOnly, limit = 20, cursor } = options;

  const where: Prisma.NotificationWhereInput = { userId };
  if (unreadOnly) where.isRead = false;

  const notifications = await prisma.notification.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const hasMore = notifications.length > limit;
  const items = hasMore ? notifications.slice(0, limit) : notifications;
  const nextCursor = hasMore ? items[items.length - 1]?.id : undefined;

  const unreadCount = await prisma.notification.count({
    where: { userId, isRead: false },
  });

  return { data: items, meta: { nextCursor, unreadCount } };
}

export async function markRead(
  prisma: PrismaClient,
  notificationId: string,
  userId: string,
) {
  const notification = await prisma.notification.findFirst({
    where: { id: notificationId, userId },
  });
  if (!notification) return { error: "NOT_FOUND" as const, message: "Notification not found" };

  const updated = await prisma.notification.update({
    where: { id: notificationId },
    data: { isRead: true, readAt: new Date() },
  });

  return { data: updated };
}

export async function markAllRead(
  prisma: PrismaClient,
  userId: string,
) {
  const result = await prisma.notification.updateMany({
    where: { userId, isRead: false },
    data: { isRead: true, readAt: new Date() },
  });

  return { data: { count: result.count } };
}

export async function createNotification(
  prisma: PrismaClient,
  data: {
    userId: string;
    type: string;
    title: string;
    body?: string;
    data?: Prisma.InputJsonValue;
  },
) {
  const notification = await prisma.notification.create({
    data: {
      userId: data.userId,
      type: data.type,
      title: data.title,
      body: data.body,
      data: data.data,
    },
  });

  return { data: notification };
}
