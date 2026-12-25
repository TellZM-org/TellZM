/**
 * Who the `email.send` action of an app wire may write to: active members of the
 * wire's own workspace who can open what the message is about, and nobody else
 * (owner decision 2026-12-13, spec 078 T239 item 3; spec 086). An entry may be "assignee", "creator", a member's user id or a
 * member's email address.
 */
import type { PrismaClient } from "@prisma/client";
import { whoMayBeTold, type NotificationAbout } from "../../services/notification-about.js";

export type EmailRecipient = { userId: string; email: string };

export async function resolveEmailRecipients(
  prisma: PrismaClient,
  about: NonNullable<NotificationAbout>,
  to: unknown,
  task: Record<string, unknown> | null,
): Promise<{ members: EmailRecipient[]; refused: string[] }> {
  const entries = (Array.isArray(to) ? to : [to]).filter(
    (x): x is string => typeof x === "string" && x.trim() !== "",
  );
  const members = new Map<string, EmailRecipient>();
  const refused: string[] = [];

  for (const entry of entries) {
    const isKeyword = entry === "assignee" || entry === "creator";
    const wanted = isKeyword ? task?.[`${entry}Id`] : entry.trim();
    // A keyword with no task (rule save) or an empty slot names nobody.
    if (typeof wanted !== "string" || wanted === "") continue;

    const user = await prisma.user.findFirst({
      where: wanted.includes("@") ? { email: { equals: wanted, mode: "insensitive" } } : { id: wanted },
      select: { id: true, email: true },
    });
    if (user && (await whoMayBeTold(prisma, [user.id], about)).has(user.id)) {
      members.set(user.id, { userId: user.id, email: user.email });
    } else {
      refused.push(entry);
    }
  }

  return { members: [...members.values()], refused };
}
