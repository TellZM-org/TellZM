import { z } from "zod";
import { instantiateTemplate } from "../../../services/template-instantiation.service.js";
import { priorEffect, recordEffectAfter } from "../step-effects.js";
import { IdSchema, SETTINGS_INVALID, TemplateTextSchema, readConfig } from "./config-schemas.js";
import { dryRunOutcome, failed, ownerHolds } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// project.create_from_template (catalogue "Other actions"): creates a project from a project template of this
// workspace, as the owner, with the owner's create_projects right. The project's sections and tasks come from
// the template's structure, made by instantiateTemplate (the service the REST route uses).
//
// The template is looked up in this workspace before the service runs; instantiateTemplate itself checks the
// owner is an active member of the target workspace and, unless an admin approved the step, may create projects. The run's origin goes to the service, so the tasks it
// creates publish with it and can chain. A dry run makes the same checks and writes nothing.

const Config = z.object({ templateId: IdSchema, name: TemplateTextSchema });

const CANNOT_CREATE = "The workflow's owner cannot create projects";
const NOT_IN_WORKSPACE = "That project template is not in this workspace";

async function createFromTemplate(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const template = await ctx.prisma.template.findFirst({
    where: { id: config.templateId, workspaceId: ctx.workspaceId },
    select: { id: true, name: true },
  });
  if (template === null) return failed(NOT_IN_WORKSPACE);
  // Checked at run time too: the owner's rights may have changed since the authority check. Not under
  // approved authority (T088): an admin approved this step.
  if (ctx.approvedAuthority === undefined) {
    const held = await ownerHolds(ctx, "create_projects", CANNOT_CREATE);
    if (!held.allowed) return failed(CANNOT_CREATE);
  }

  if (dry) {
    return dryRunOutcome({
      templateId: template.id,
      projectName: config.name,
      plan: `Would create project ${config.name} from ${template.name}`,
    });
  }

  // At most once per run step (R8): a resumed step returns the project it already created.
  const prior = await priorEffect(ctx.prisma, ctx.source.runId, ctx.stepId);
  if (prior !== null) {
    return { status: "succeeded", details: { projectId: prior.itemId, reused: true }, outputs: { projectId: prior.itemId } };
  }

  const result = await instantiateTemplate(
    ctx.prisma,
    template.id,
    ctx.ownerId,
    { workspaceId: ctx.workspaceId, name: config.name, variables: {}, componentChoices: {} },
    { origin: ctx.source.origin, ...(ctx.approvedAuthority && { authority: ctx.approvedAuthority }) },
  );
  if ("error" in result) return failed(result.message, { code: result.error, templateId: template.id });

  const project = result.data.rootProject;
  await recordEffectAfter(ctx.prisma, ctx.source.runId, ctx.stepId, { itemKind: "project", itemId: project.id });
  return {
    status: "succeeded",
    details: { projectId: project.id, name: project.name, tasksCreated: result.data.totalTasksCreated },
    outputs: { projectId: project.id },
  };
}

export const projectCreateFromTemplate: ActionModule = {
  type: "project.create_from_template",
  authority: async (owner: OwnerContext, config): Promise<Authority> => {
    const held = await ownerHolds(owner, "create_projects", CANNOT_CREATE);
    if (!held.allowed) return held;
    const target = readConfig(Config.pick({ templateId: true }), config);
    if (target === null) return { allowed: false, reason: SETTINGS_INVALID, requirement: "create_projects", kind: "boundary" };
    const template = await owner.prisma.template.findFirst({
      where: { id: target.templateId, workspaceId: owner.workspaceId },
      select: { id: true },
    });
    if (template === null) {
      return { allowed: false, reason: NOT_IN_WORKSPACE, requirement: "create_projects", kind: "boundary" };
    }
    return { allowed: true };
  },
  plan: (ctx) => createFromTemplate(ctx, true),
  run: (ctx) => createFromTemplate(ctx, false),
};
