/**
 * Who a workflow's `email.send` action may write to: active members of the
 * rule's own workspace, and nobody else (owner decision 2026-12-13, spec 078
 * T239 item 3). An entry may be "assignee", "creator", a member's user id or a
 * member's email address.
 */
import type { PrismaClient } from "@prisma/client";
import { isActiveWorkspaceMember } from "../workspace-guard.js";

export type EmailRecipient = { userId: string; email: string };

export async function resolveEmailRecipients(
  prisma: PrismaClient,
  workspaceId: string,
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
    if (user && (await isActiveWorkspaceMember(prisma, workspaceId, user.id))) {
      members.set(user.id, { userId: user.id, email: user.email });
    } else {
      refused.push(entry);
    }
  }

  return { members: [...members.values()], refused };
}
