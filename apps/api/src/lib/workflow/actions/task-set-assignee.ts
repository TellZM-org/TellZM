import { z } from "zod";
import { AssigneeTargetSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { CANNOT_EDIT, applyTaskUpdate, failed, ownerHolds, resolveAssignee } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.set_assignee (catalogue "Task actions"): edit_tasks covering the task; runs through updateTask.
// `to` names a user, the creator, the triggering person, or nobody. A person who is not an active
// member of the workspace is refused, with their name in the reason.

const Config = z.object({ to: AssigneeTargetSchema });

async function setAssignee(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  return applyTaskUpdate(ctx, dry, async (task) => {
    const who = await resolveAssignee(ctx, config.to, task);
    if (!who.ok) return who;
    return { ok: true, value: { data: { assigneeId: who.value }, details: { assigneeId: who.value } } };
  });
}

export const taskSetAssignee: ActionModule = {
  type: "task.set_assignee",
  authority: (owner) => ownerHolds(owner, "edit_tasks", CANNOT_EDIT),
  plan: (ctx) => setAssignee(ctx, true),
  run: (ctx) => setAssignee(ctx, false),
};
