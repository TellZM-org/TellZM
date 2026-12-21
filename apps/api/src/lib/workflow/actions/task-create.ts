import { z } from "zod";
import {
  AssigneeTargetSchema,
  DateTextSchema,
  IdSchema,
  LongTemplateSchema,
  PrioritySchema,
  SETTINGS_INVALID,
  TemplateTextSchema,
  readConfig,
} from "./config-schemas.js";
import {
  CANNOT_CREATE,
  CANNOT_CREATE_HERE,
  createOnce,
  failed,
  ownerCanCreateInProject,
  ownerHolds,
  ownerSeesProject,
  resolveAssignee,
  richTextOf,
} from "./task-common.js";
import { parseDueDate } from "./task-set-due-date.js";
import type { ActionModule, ActionRunContext, Authority, StepOutcome } from "./registry.js";

// task.create (catalogue "Task actions"): create_tasks in the project; runs through createTask.
// Created once per run step: a resumed run returns the task it already made (createOnce).
// `creator` in `assignee` means the creator of the item task, the one the rule is about.

const Config = z.object({
  projectId: IdSchema,
  sectionId: IdSchema.optional(),
  title: TemplateTextSchema,
  description: LongTemplateSchema.optional(),
  assignee: AssigneeTargetSchema.optional(),
  priority: PrioritySchema.optional(),
  dueDate: DateTextSchema.optional(),
});

async function createTaskStep(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  // Checked at run time too: the owner's rights may have changed since the authority check.
  if (!(await ownerCanCreateInProject(ctx, config.projectId, ctx.approvedAuthority))) return failed(CANNOT_CREATE_HERE);

  if (config.sectionId !== undefined) {
    const section = await ctx.prisma.section.findFirst({
      where: { id: config.sectionId, projectId: config.projectId, deletedAt: null },
      select: { id: true },
    });
    if (section === null) return failed("That section is not in that project");
  }

  let dueDate: string | undefined;
  if (config.dueDate !== undefined) {
    const due = parseDueDate(config.dueDate, new Date(), ctx.context.timeZone);
    if (due === null) return failed(`${config.dueDate} is not a date`);
    dueDate = due.toISOString();
  }

  let assigneeId: string | null | undefined;
  if (config.assignee !== undefined) {
    const who = await resolveAssignee(ctx, config.assignee, ctx.context.task);
    if (!who.ok) return who.outcome;
    assigneeId = who.value;
  }

  return createOnce(
    ctx,
    dry,
    {
      projectId: config.projectId,
      sectionId: config.sectionId,
      title: config.title,
      description: richTextOf(config.description),
      status: "todo",
      priority: config.priority,
      assigneeId: assigneeId ?? undefined,
      dueDate,
    },
    { title: config.title, projectId: config.projectId },
  );
}

export const taskCreate: ActionModule = {
  type: "task.create",
  authority: async (owner, config): Promise<Authority> => {
    const held = await ownerHolds(owner, "create_tasks", CANNOT_CREATE);
    if (!held.allowed) return held;
    const target = readConfig(Config.pick({ projectId: true }), config);
    if (target === null) return { allowed: false, reason: SETTINGS_INVALID, requirement: "create_tasks", kind: "boundary" };
    if (!(await ownerSeesProject(owner, target.projectId))) {
      return {
        allowed: false,
        reason: "The workflow's owner cannot create tasks in that project",
        requirement: "create_tasks",
        kind: "boundary",
      };
    }
    return { allowed: true };
  },
  plan: (ctx) => createTaskStep(ctx, true),
  run: (ctx) => createTaskStep(ctx, false),
};
