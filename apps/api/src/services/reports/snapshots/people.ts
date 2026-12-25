import type { PrismaClient } from "@prisma/client";
import { FORMER_MEMBER } from "./strip.js";

/** The names people have now. A closed account has none left and is shown as a former member. */
export async function namesOf(db: PrismaClient, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: [...new Set(userIds)] } },
    select: { id: true, name: true, email: true, anonymisedAt: true },
  });
  return new Map(users.map((user) => [user.id, user.anonymisedAt ? FORMER_MEMBER : user.name ?? user.email]));
}
