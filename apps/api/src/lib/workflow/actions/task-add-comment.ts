import { z } from "zod";
import { createComment } from "../../../services/comment.service.js";
import { LongTemplateSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { priorEffect, recordEffect } from "./effect-once.js";
import { dryRunOutcome, failed, itemTaskFor, ownerHolds, richTextOf, serviceFailure } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.add_comment (catalogue "Task actions"): the owner must be able to see the task (the service also refuses a
// guest). The text is one plain paragraph, so the comment has no mention in it: a mention is a node the body
// carries, and this action writes none. Created once per run step (effect row). Runs through createComment, with
// the workflow source, so the activity row names the workflow.

const Config = z.object({ text: LongTemplateSchema });

const CANNOT_COMMENT = "The workflow's owner cannot comment on this task";
const EMPTY_COMMENT = "The comment is empty";

async function addComment(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const found = await itemTaskFor(ctx, "view_projects", CANNOT_COMMENT);
  if (!found.ok) return found.outcome;
  const body = richTextOf(config.text);
  if (body === undefined) return failed(EMPTY_COMMENT);
  const taskId = found.value.id;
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
  authority: (owner) => ownerHolds(owner, "view_projects", CANNOT_COMMENT),
  plan: (ctx) => addComment(ctx, true),
  run: (ctx) => addComment(ctx, false),
};
