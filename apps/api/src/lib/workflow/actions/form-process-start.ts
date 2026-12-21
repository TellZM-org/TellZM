import { z } from "zod";
import { triggerInstance } from "../../../services/form-process/engine.service.js";
import { isServiceError } from "../../service-result.js";
import { priorEffect, recordEffectAfter } from "../step-effects.js";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { failed, ownerHolds } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// form_process.start (catalogue "Other actions"): starts a form process from a published template of this
// workspace, as the owner, with the owner's trigger_processes right. The start is the engine's own trigger
// function (triggerInstance), so the first steps become active and the deadlines are set there.
//
// triggerInstance looks a template up by id in every workspace, so this module refuses a template that is
// not this workspace's before the engine is called. A dry run makes the same checks and writes nothing.
//
// Origin: triggerInstance publishes nothing when it starts (the instance's own events come at completion),
// so the run's origin has no change to ride on at this step. Nothing is added to the engine for it.

const Config = z.object({
  templateId: IdSchema,
  // Starting values, keyed by field id. Text may hold placeholders, already rendered by the runner.
  values: z.record(IdSchema, z.string().max(10_000)).optional(),
});

const CANNOT_START = "The workflow's owner cannot start form processes";
const NOT_IN_WORKSPACE = "That process template is not in this workspace";
const NOT_PUBLISHED = "Only a published process template can be started";

async function start(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const template = await ctx.prisma.formProcessTemplate.findFirst({
    where: { id: config.templateId, workspaceId: ctx.workspaceId },
    select: { id: true, name: true, status: true },
  });
  if (template === null) return failed(NOT_IN_WORKSPACE);
  // Checked at run time too: the owner's rights may have changed since the authority check. Not under
  // approved authority (T088): an admin approved this step.
  if (ctx.approvedAuthority === undefined) {
    const held = await ownerHolds(ctx, "trigger_processes", CANNOT_START);
    if (!held.allowed) return failed(CANNOT_START);
  }
  if (template.status !== "PUBLISHED") return failed(NOT_PUBLISHED, { templateId: template.id });

  if (dry) {
    return {
      status: "succeeded",
      details: { dryRun: true, templateId: template.id, plan: `Would start process ${template.name}` },
    };
  }

  // At most once per run step (R8): a resumed step returns the instance it already started.
  const prior = await priorEffect(ctx.prisma, ctx.source.runId, ctx.stepId);
  if (prior !== null) {
    const instance = await ctx.prisma.formProcessInstance.findUnique({
      where: { id: prior.itemId },
      select: { masterRecordId: true },
    });
    return {
      status: "succeeded",
      details: { instanceId: prior.itemId, templateId: template.id, reused: true },
      outputs: { instanceId: prior.itemId, masterRecordId: instance?.masterRecordId ?? null },
    };
  }

  const result = await triggerInstance(ctx.prisma, template.id, ctx.ownerId, config.values ?? {});
  if (isServiceError(result)) return failed(result.message, { code: result.error, templateId: template.id });
  await recordEffectAfter(ctx.prisma, ctx.source.runId, ctx.stepId, { itemKind: "form_process_instance", itemId: result.data.instanceId });
  return {
    status: "succeeded",
    details: { instanceId: result.data.instanceId, templateId: template.id, activeNodes: result.data.activeNodes },
    outputs: { instanceId: result.data.instanceId, masterRecordId: result.data.masterRecordId },
  };
}

export const formProcessStart: ActionModule = {
  type: "form_process.start",
  authority: async (owner: OwnerContext, config): Promise<Authority> => {
    const held = await ownerHolds(owner, "trigger_processes", CANNOT_START);
    if (!held.allowed) return held;
    const target = readConfig(Config.pick({ templateId: true }), config);
    if (target === null) return { allowed: false, reason: SETTINGS_INVALID, requirement: "trigger_processes", kind: "boundary" };
    const template = await owner.prisma.formProcessTemplate.findFirst({
      where: { id: target.templateId, workspaceId: owner.workspaceId },
      select: { id: true },
    });
    if (template === null) {
      return { allowed: false, reason: NOT_IN_WORKSPACE, requirement: "trigger_processes", kind: "boundary" };
    }
    return { allowed: true };
  },
  plan: (ctx) => start(ctx, true),
  run: (ctx) => start(ctx, false),
};
