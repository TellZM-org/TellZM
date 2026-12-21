import { z } from "zod";
import {
  AssigneeTargetSchema,
  DateTextSchema,
  SETTINGS_INVALID,
  TemplateTextSchema,
  readConfig,
} from "./config-schemas.js";
import {
  CANNOT_CREATE,
  CANNOT_CREATE_HERE,
  NO_TASK,
  createOnce,
  failed,
  ownerCanCreateInProject,
  ownerHolds,
  resolveAssignee,
} from "./task-common.js";
import { parseDueDate } from "./task-set-due-date.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.create_subtask (catalogue "Task actions"): the subtask's parent is the item task, and it lives
// in the same project. The scope is the PROJECT: the owner must be able to create tasks there, not
// merely be the creator of the item task (point 5). Created once per run step.

const Config = z.object({
  title: TemplateTextSchema,
  assignee: AssigneeTargetSchema.optional(),
  dueDate: DateTextSchema.optional(),
});

async function createSubtask(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const parent = ctx.context.task;
  if (parent === undefined) return failed(NO_TASK);
  if (!(await ownerCanCreateInProject(ctx, parent.projectId, ctx.approvedAuthority))) return failed(CANNOT_CREATE_HERE);

  let dueDate: string | undefined;
  if (config.dueDate !== undefined) {
    const due = parseDueDate(config.dueDate, new Date(), ctx.context.timeZone);
    if (due === null) return failed(`${config.dueDate} is not a date`);
    dueDate = due.toISOString();
  }

  let assigneeId: string | null | undefined;
  if (config.assignee !== undefined) {
    const who = await resolveAssignee(ctx, config.assignee, parent);
    if (!who.ok) return who.outcome;
    assigneeId = who.value;
  }

  return createOnce(
    ctx,
    dry,
    {
      projectId: parent.projectId,
      parentTaskId: parent.id,
      title: config.title,
      status: "todo",
      assigneeId: assigneeId ?? undefined,
      dueDate,
    },
    { title: config.title, parentTaskId: parent.id },
  );
}

export const taskCreateSubtask: ActionModule = {
  type: "task.create_subtask",
  authority: (owner) => ownerHolds(owner, "create_tasks", CANNOT_CREATE),
  plan: (ctx) => createSubtask(ctx, true),
  run: (ctx) => createSubtask(ctx, false),
};
