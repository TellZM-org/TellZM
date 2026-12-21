import { z } from "zod";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { CANNOT_EDIT, appendSortOrder, applyTaskMove, failed, ownerHolds } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.move_section (catalogue "Task actions"): edit_tasks covering the task; runs through moveTask.
// The section must be one of the task's own project. A section in another project is a move to
// another project, which is task.move_project's job.

const Config = z.object({ projectId: IdSchema, sectionId: IdSchema });

async function moveSection(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  return applyTaskMove(ctx, dry, async (task) => {
    if (config.projectId !== task.projectId) {
      return { ok: false, outcome: failed("That section is in another project; use Move to project") };
    }
    const section = await ctx.prisma.section.findFirst({
      where: { id: config.sectionId, projectId: config.projectId, deletedAt: null },
      select: { id: true },
    });
    if (section === null) return { ok: false, outcome: failed("That section is not in this project") };
    const sortOrder = await appendSortOrder(ctx.prisma, { projectId: config.projectId, sectionId: config.sectionId });
    return {
      ok: true,
      value: {
        data: { sectionId: config.sectionId, sortOrder },
        details: { sectionId: config.sectionId },
      },
    };
  });
}

export const taskMoveSection: ActionModule = {
  type: "task.move_section",
  authority: (owner) => ownerHolds(owner, "edit_tasks", CANNOT_EDIT),
  plan: (ctx) => moveSection(ctx, true),
  run: (ctx) => moveSection(ctx, false),
};
