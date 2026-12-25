import type { PrismaClient } from "@prisma/client";
import { whoMayBeTold } from "../../../services/notification-about.js";
import { aboutItem } from "../../../services/workflow/item-access.js";
import { isActiveWorkspaceMember } from "../../workspace-guard.js";
import type { ActionRunContext } from "./registry.js";
import type { Recipient } from "./config-schemas.js";

// Recipients of a notify or email step (spec 080, catalogue "Other actions"). A recipient kind is
// turned into a user id from the item task and the triggering person, and only active members of
// the rule's workspace who can open the item of the run may receive a message about it (spec 086).
// Each person left out is named with a reason.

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

/** Who gets a message of this run: members who can open the item it is about. */
export async function toldOf(ctx: ActionRunContext, ids: readonly string[]): Promise<{ told: string[]; skipped: SkippedRecipient[] }> {
  const { members, skipped } = await membersOf(ctx.prisma, ctx.workspaceId, ids);
  const open = await whoMayBeTold(ctx.prisma, members, aboutItem(ctx.event));
  const closedTo = members.filter((userId) => !open.has(userId));
  return {
    told: members.filter((userId) => open.has(userId)),
    skipped: [...skipped, ...closedTo.map((userId) => ({ kind: "user", userId, reason: CANNOT_OPEN }))],
  };
}

const CANNOT_OPEN = "Cannot open what this run is about";

/** For a step that told some and left out others because they cannot open the item. */
export function leftOutReason(skipped: readonly SkippedRecipient[]): { plainReason?: string } {
  const count = skipped.filter(({ reason }) => reason === CANNOT_OPEN).length;
  if (count === 0) return {};
  return { plainReason: `${count === 1 ? "1 person was" : `${count} people were`} left out, because they cannot open what this run is about` };
}

/** Why nobody was left to tell. */
export function nobodyReason(skipped: readonly SkippedRecipient[]): string {
  return skipped.some(({ reason }) => reason === CANNOT_OPEN)
    ? "No recipient can open what this run is about"
    : "No recipient is a member of this workspace";
}
