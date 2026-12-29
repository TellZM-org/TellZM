import { z } from "zod";
import { createComment } from "../../../services/comment.service.js";
import { LongTemplateSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { priorEffect, recordEffect } from "./effect-once.js";
import { openTask } from "../../../services/project-access/index.js";
import { NO_TASK, dryRunOutcome, failed, richTextOf, serviceFailure } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.add_comment (catalogue "Task actions"): the task must be open to the owner, by its project or an assignment, and
// the owner is no guest. No right of a role is asked, because commenting has none. The text is one plain paragraph, so the comment has no mention in it: a mention is a node the body
// carries, and this action writes none. Created once per run step (effect row). Runs through createComment, with
// the workflow source, so the activity row names the workflow.

const Config = z.object({ text: LongTemplateSchema });

const CANNOT_COMMENT = "The workflow's owner cannot comment on this task";
const EMPTY_COMMENT = "The comment is empty";

async function addComment(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const task = ctx.context.task;
  if (task === undefined) return failed(NO_TASK);
  const opened = await openTask(ctx.prisma, task.id, ctx.ownerId, "take_part");
  if ("error" in opened) return failed(CANNOT_COMMENT);
  const body = richTextOf(config.text);
  if (body === undefined) return failed(EMPTY_COMMENT);
  const taskId = task.id;
  if (dry) return dryRunOutcome({ taskId });

  const prior = await priorEffect(ctx, "commentId");
  if (prior !== null) return prior;

  const result = await createComment(ctx.prisma, taskId, ctx.ownerId, body, { source: ctx.source });
  if ("error" in result) return serviceFailure(result.error);
  await recordEffect(ctx, "comment", result.data.id);
  return { status: "succeeded", details: { taskId, commentId: result.data.id }, outputs: { commentId: result.data.id } };
}

export const taskAddComment: ActionModule = {
  type: "task.add_comment",
  authority: async () => ({ allowed: true }),
  plan: (ctx) => addComment(ctx, true),
  run: (ctx) => addComment(ctx, false),
};
