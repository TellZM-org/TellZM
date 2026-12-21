import { z } from "zod";
import { createItem } from "../../../services/checklist.service.js";
import { TemplateTextSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { priorEffect, recordEffect } from "./effect-once.js";
import { CANNOT_EDIT, dryRunOutcome, failed, itemTaskFor, ownerHolds, serviceFailure } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.add_checklist_item (catalogue "Task actions"): edit_tasks covering the task; runs through checklistService.
// Created once per run step (effect row). The item joins the checklist at the end, as a person's item does.

const Config = z.object({ text: TemplateTextSchema, mandatory: z.boolean().optional() });

async function addItem(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const found = await itemTaskFor(ctx, "edit_tasks");
  if (!found.ok) return found.outcome;
  const taskId = found.value.id;
  if (dry) return dryRunOutcome({ taskId, text: config.text, mandatory: config.mandatory ?? false });

  const prior = await priorEffect(ctx, "checklistItemId");
  if (prior !== null) return prior;

  const result = await createItem(
    ctx.prisma,
    taskId,
    ctx.ownerId,
    { title: config.text, isRecurring: false, mandatory: config.mandatory ?? false },
    { source: ctx.source },
  );
  if ("error" in result) return serviceFailure(result.error);
  await recordEffect(ctx, "checklist_item", result.data.id);
  return {
    status: "succeeded",
    details: { taskId, checklistItemId: result.data.id },
    outputs: { checklistItemId: result.data.id },
  };
}

export const taskAddChecklistItem: ActionModule = {
  type: "task.add_checklist_item",
  authority: (owner) => ownerHolds(owner, "edit_tasks", CANNOT_EDIT),
  plan: (ctx) => addItem(ctx, true),
  run: (ctx) => addItem(ctx, false),
};
