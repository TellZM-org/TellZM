import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { addTagToTask, removeTagFromTask } from "../../../services/tag.service.js";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { CANNOT_EDIT, dryRunOutcome, failed, itemTaskFor, ownerHolds, serviceFailure } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// task.add_tag and task.remove_tag (catalogue "Task actions"): edit_tasks covering the task; runs through the tag
// service with the workflow source. A tag of another workspace is a boundary refusal (spec 078 §2 item 4): it is
// refused at authority and again when the step runs, so a tag moved or planted later is refused too.

const Config = z.object({ tagId: IdSchema });

const TAG_ELSEWHERE = "That tag is not in this workspace";

/** Whether the tag exists in the workspace (the tag's workspace, not the task's, is what the service compares). */
async function tagInWorkspace(prisma: PrismaClient, tagId: string, workspaceId: string): Promise<boolean> {
  const tag = await prisma.tag.findUnique({ where: { id: tagId }, select: { workspaceId: true } });
  return tag !== null && tag.workspaceId === workspaceId;
}

async function tagAuthority(owner: OwnerContext, config: unknown): Promise<Authority> {
  const held = await ownerHolds(owner, "edit_tasks", CANNOT_EDIT);
  if (!held.allowed) return held;
  const target = readConfig(Config, config);
  if (target === null) return { allowed: false, reason: SETTINGS_INVALID, requirement: "edit_tasks", kind: "boundary" };
  if (!(await tagInWorkspace(owner.prisma, target.tagId, owner.workspaceId))) {
    return { allowed: false, reason: TAG_ELSEWHERE, requirement: "edit_tasks", kind: "boundary" };
  }
  return { allowed: true };
}

/** Shared by both modules: checks the item and the tag, then makes the change (or only reports it, for a dry run). */
async function changeTag(ctx: ActionRunContext, dry: boolean, add: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const found = await itemTaskFor(ctx, "edit_tasks");
  if (!found.ok) return found.outcome;
  const taskId = found.value.id;
  if (!(await tagInWorkspace(ctx.prisma, config.tagId, ctx.workspaceId))) return failed(TAG_ELSEWHERE);
  if (dry) return dryRunOutcome({ taskId, tagId: config.tagId });

  const result = add
    ? await addTagToTask(ctx.prisma, taskId, config.tagId, ctx.ownerId, { source: ctx.source })
    : await removeTagFromTask(ctx.prisma, taskId, config.tagId, ctx.ownerId, { source: ctx.source });
  if ("error" in result) return serviceFailure(result.error);
  return { status: "succeeded", details: { taskId, tagId: config.tagId } };
}

export const taskAddTag: ActionModule = {
  type: "task.add_tag",
  authority: tagAuthority,
  plan: (ctx) => changeTag(ctx, true, true),
  run: (ctx) => changeTag(ctx, false, true),
};

export const taskRemoveTag: ActionModule = {
  type: "task.remove_tag",
  authority: tagAuthority,
  plan: (ctx) => changeTag(ctx, true, false),
  run: (ctx) => changeTag(ctx, false, false),
};
