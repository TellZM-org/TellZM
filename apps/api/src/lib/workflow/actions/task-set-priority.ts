import { z } from "zod";
import { PrioritySchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { CANNOT_EDIT, applyTaskUpdate, failed, ownerHolds } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.set_priority (catalogue "Task actions"): edit_tasks covering the task; runs through updateTask.

const Config = z.object({ priority: PrioritySchema });

async function setPriority(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  return applyTaskUpdate(ctx, dry, async () => ({
    ok: true,
    value: { data: { priority: config.priority }, details: { priority: config.priority } },
  }));
}

export const taskSetPriority: ActionModule = {
  type: "task.set_priority",
  authority: (owner) => ownerHolds(owner, "edit_tasks", CANNOT_EDIT),
  plan: (ctx) => setPriority(ctx, true),
  run: (ctx) => setPriority(ctx, false),
};
