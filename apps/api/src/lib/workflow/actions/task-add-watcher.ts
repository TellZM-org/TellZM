import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { watchTask } from "../../../services/task-watcher.service.js";
import { getAccessibleProjectIds } from "../../../services/permission-check.js";
import { RecipientsSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { recipientIds, membersOf } from "./recipients.js";
import { dryRunOutcome, failed, itemTaskFor, ownerHolds, ownerSeesProject, serviceFailure, CANNOT_EDIT } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// task.add_watcher (catalogue "Task watchers", research R17 D1; orchestrator ruling, round 37a).
//
// - authority: the owner holds edit_tasks, and every person named by id belongs to this workspace's people (a
//   WorkspaceMember row, active or not). A person from another workspace is a boundary refusal here.
// - run and plan: the owner must see the task and hold edit_tasks over it. A named person who is not an active
//   member, or who cannot see the task, is SKIPPED: the step still succeeds, that person is not added, and a plain
//   note says why. A recipient kind that names nobody (no assignee, say) is skipped with its reason too.
// Watching is idempotent: someone already watching the task is a success. Written through watchTask, as the owner.

const Config = z.object({ users: RecipientsSchema });

const CANNOT_SEE = "The workflow's owner cannot see this task";
const NOT_IN_WORKSPACE = "is not a member of this workspace, so they were not added";
const CANNOT_SEE_TASK = "cannot see this task, so they were not added";
const NOT_OF_WORKSPACE = "A person named in this step does not belong to this workspace";

/** The name to show in a note: the person's name, or a neutral word when there is none. */
async function nameOf(prisma: PrismaClient, userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  const name = user?.name?.trim();
  return name ? name : "That person";
}

/** Authority: the owner holds edit_tasks, and each id named belongs to this workspace's people. */
export async function watcherAuthority(owner: OwnerContext, config: unknown): Promise<Authority> {
  const parsed = Config.safeParse(config);
  if (!parsed.success) return { allowed: false, reason: SETTINGS_INVALID, requirement: "settings", kind: "boundary" };
  for (const recipient of parsed.data.users) {
    if (recipient.kind !== "user") continue;
    const row = await owner.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: owner.workspaceId, userId: recipient.userId } },
      select: { id: true },
    });
    if (row === null) return { allowed: false, reason: NOT_OF_WORKSPACE, requirement: "workspace member", kind: "boundary" };
  }
  return ownerHolds(owner, "edit_tasks", CANNOT_EDIT);
}

async function addWatchers(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const found = await itemTaskFor(ctx, "edit_tasks");
  if (!found.ok) return found.outcome;
  const task = found.value;
  if (!(await ownerSeesProject(ctx, task.projectId))) return failed(CANNOT_SEE);

  const notes: string[] = [];
  const named = recipientIds(ctx, config.users);
  notes.push(...named.skipped.map((skip) => skip.reason));

  // Not an active member: skipped, with a note naming them.
  const members = await membersOf(ctx.prisma, ctx.workspaceId, named.ids);
  for (const skip of members.skipped) {
    if (skip.userId === undefined) continue;
    notes.push(`${await nameOf(ctx.prisma, skip.userId)} ${NOT_IN_WORKSPACE}`);
  }

  // An active member who cannot see the task: skipped, with a note naming them.
  const eligible: string[] = [];
  for (const userId of members.members) {
    const visible = (await getAccessibleProjectIds(ctx.prisma, userId, ctx.workspaceId)).includes(task.projectId);
    if (visible) eligible.push(userId);
    else notes.push(`${await nameOf(ctx.prisma, userId)} ${CANNOT_SEE_TASK}`);
  }

  if (dry) return dryRunOutcome({ taskId: task.id, watcherIds: eligible, notes });

  const added: string[] = [];
  for (const userId of eligible) {
    const result = await watchTask(ctx.prisma, task.id, ctx.ownerId, userId);
    if ("error" in result) {
      if (result.error !== "INVALID_WATCHER") return serviceFailure(result.error);
      notes.push(`${await nameOf(ctx.prisma, userId)} ${CANNOT_SEE_TASK}`);
      continue;
    }
    added.push(userId);
  }
  return {
    status: "succeeded",
    details: { taskId: task.id, watcherIds: added, notes },
    outputs: { taskId: task.id, watcherIds: added, notes },
  };
}

export const taskAddWatcher: ActionModule = {
  type: "task.add_watcher",
  authority: (owner, config) => watcherAuthority(owner, config),
  plan: (ctx) => addWatchers(ctx, true),
  run: (ctx) => addWatchers(ctx, false),
};
