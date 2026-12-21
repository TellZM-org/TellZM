import { z } from "zod";
import { canCompleteTask } from "../../../services/task.service.js";
import { StatusSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import {
  CANNOT_EDIT,
  CHECKLIST_REASON,
  applyTaskUpdate,
  failed,
  ownerHolds,
  statusProblem,
} from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.set_status (catalogue "Task actions"): edit_tasks covering the task; runs through updateTask,
// so the mandatory-checklist guard applies.

const Config = z.object({ status: StatusSchema });

// Statuses that count as finished (task.service.ts, TERMINAL_TASK_STATUSES).
const FINISHED = new Set(["done", "completed"]);

async function setStatus(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  return applyTaskUpdate(ctx, dry, async (task) => {
    const problem = await statusProblem(ctx.prisma, task.projectId, config.status);
    if (problem !== null) return { ok: false, outcome: failed(problem) };
    // The checklist guard only bites on a move into "finished" (the same test updateTask makes).
    if (FINISHED.has(config.status.toLowerCase()) && !FINISHED.has(task.status.toLowerCase())) {
      const checklist = await canCompleteTask(ctx.prisma, task.id);
      if (!checklist.ok) {
        return { ok: false, outcome: failed(CHECKLIST_REASON, { blockingItems: checklist.blockingItems }) };
      }
    }
    return { ok: true, value: { data: { status: config.status }, details: { status: config.status } } };
  });
}

export const taskSetStatus: ActionModule = {
  type: "task.set_status",
  authority: (owner) => ownerHolds(owner, "edit_tasks", CANNOT_EDIT),
  plan: (ctx) => setStatus(ctx, true),
  run: (ctx) => setStatus(ctx, false),
};
