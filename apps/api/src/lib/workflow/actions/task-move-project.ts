import { z } from "zod";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import {
  CANNOT_EDIT,
  CANNOT_MOVE_TO_PROJECT,
  appendSortOrder,
  applyTaskMove,
  failed,
  ownerCanCreateInProject,
  ownerHolds,
  ownerSeesProject,
} from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, StepOutcome } from "./registry.js";

// task.move_project (catalogue "Task actions"): edit_tasks covering the task, and create_tasks in the
// target project; runs through moveTask. Without a section the task goes to no section of that project.

const Config = z.object({ projectId: IdSchema, sectionId: IdSchema.optional() });

async function moveProject(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  return applyTaskMove(ctx, dry, async () => {
    if (!(await ownerCanCreateInProject(ctx, config.projectId, ctx.approvedAuthority))) return { ok: false, outcome: failed(CANNOT_MOVE_TO_PROJECT) };
    if (config.sectionId !== undefined) {
      const section = await ctx.prisma.section.findFirst({
        where: { id: config.sectionId, projectId: config.projectId, deletedAt: null },
        select: { id: true },
      });
      if (section === null) return { ok: false, outcome: failed("That section is not in the target project") };
    }
    const sectionId = config.sectionId ?? null;
    const sortOrder = await appendSortOrder(ctx.prisma, { projectId: config.projectId, sectionId });
    return {
      ok: true,
      value: {
        data: { projectId: config.projectId, sectionId, sortOrder },
        details: { projectId: config.projectId, sectionId },
      },
    };
  });
}

export const taskMoveProject: ActionModule = {
  type: "task.move_project",
  authority: async (owner, config): Promise<Authority> => {
    const held = await ownerHolds(owner, "edit_tasks", CANNOT_EDIT);
    if (!held.allowed) return held;
    const target = readConfig(Config, config);
    if (target === null) return { allowed: false, reason: SETTINGS_INVALID, requirement: "edit_tasks", kind: "boundary" };
    if (!(await ownerSeesProject(owner, target.projectId))) {
      return { allowed: false, reason: CANNOT_MOVE_TO_PROJECT, requirement: "VIEW on the target project", kind: "boundary" };
    }
    // To the target project the task is a new one (spec 088).
    return ownerHolds(owner, "create_tasks", CANNOT_MOVE_TO_PROJECT);
  },
  plan: (ctx) => moveProject(ctx, true),
  run: (ctx) => moveProject(ctx, false),
};
