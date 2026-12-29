import type { PrismaClient, Prisma } from "@prisma/client";
import { asSeenBy, storedAbout, whoMayBeTold, type NotificationAbout } from "./notification-about.js";

export async function getNotifications(
  prisma: PrismaClient,
  userId: string,
  /** With `workspaceId` only what is about something in this workspace: an assistant is connected to one. */
  options: { unreadOnly?: boolean; limit?: number; cursor?: string; workspaceId?: string },
) {
  const { unreadOnly, limit = 20, cursor, workspaceId } = options;
  const own = { userId, ...(workspaceId === undefined ? {} : { workspaceId }) };

  const where: Prisma.NotificationWhereInput = { ...own };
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
    where: { ...own, isRead: false },
  });

  return { data: await asSeenBy(prisma, userId, items), meta: { nextCursor, unreadCount } };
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

  const [seen] = await asSeenBy(prisma, userId, [updated]);
  return { data: seen ?? updated };
}

export async function markAllRead(
  prisma: PrismaClient,
  userId: string,
  workspaceId?: string,
) {
  const result = await prisma.notification.updateMany({
    where: { userId, isRead: false, ...(workspaceId === undefined ? {} : { workspaceId }) },
    data: { isRead: true, readAt: new Date() },
  });

  return { data: { count: result.count } };
}

/** An entry in the list of each person who can open what it is about. Answers who got one. */
export async function createNotification(
  prisma: PrismaClient,
  input: {
    userIds: readonly string[];
    type: string;
    title: string;
    body?: string | null;
    data?: Prisma.InputJsonObject;
    about: NotificationAbout;
  },
): Promise<Set<string>> {
  const told = await whoMayBeTold(prisma, [...new Set(input.userIds)], input.about);
  if (told.size === 0) return told;
  const { type, title, body = null } = input;
  const stored = await storedAbout(prisma, input.about, input.data);
  await prisma.notification.createMany({ data: [...told].map((userId) => ({ userId, type, title, body, ...stored })) });
  return told;
}
