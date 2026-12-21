import type { PrismaClient } from "@prisma/client";
import { isActiveWorkspaceMember } from "../../workspace-guard.js";
import type { ActionRunContext } from "./registry.js";
import type { Recipient } from "./config-schemas.js";

// Recipients of a notify or email step (spec 080, catalogue "Other actions"). A recipient kind is
// turned into a user id from the item task and the triggering person, and only active members of
// the rule's workspace may receive anything. Each person left out is named with a reason.

export type SkippedRecipient = { kind: string; userId?: string; reason: string };

/** The user ids the recipient kinds name, de-duplicated, and the kinds that named nobody. */
export function recipientIds(
  ctx: ActionRunContext,
  recipients: readonly Recipient[],
): { ids: string[]; skipped: SkippedRecipient[] } {
  const ids = new Set<string>();
  const skipped: SkippedRecipient[] = [];
  const task = ctx.context.task;
  for (const recipient of recipients) {
    switch (recipient.kind) {
      case "user":
        ids.add(recipient.userId);
        break;
      case "assignee":
        if (task?.assigneeId) ids.add(task.assigneeId);
        else skipped.push({ kind: "assignee", reason: "The task has no assignee" });
        break;
      case "creator":
        if (task?.creatorId) ids.add(task.creatorId);
        else skipped.push({ kind: "creator", reason: "The task has no creator" });
        break;
      case "triggering_person":
        if (ctx.context.actorId) ids.add(ctx.context.actorId);
        else skipped.push({ kind: "triggering_person", reason: "No one made the change that started this run" });
        break;
    }
  }
  return { ids: [...ids], skipped };
}

/** The ids that are active members of the workspace, and the ones that are not (named, not written to). */
export async function membersOf(
  prisma: PrismaClient,
  workspaceId: string,
  ids: readonly string[],
): Promise<{ members: string[]; skipped: SkippedRecipient[] }> {
  const members: string[] = [];
  const skipped: SkippedRecipient[] = [];
  for (const userId of ids) {
    if (await isActiveWorkspaceMember(prisma, workspaceId, userId)) members.push(userId);
    else skipped.push({ kind: "user", userId, reason: "Not a member of this workspace" });
  }
  return { members, skipped };
}
