import { reportError } from "../../instrument.js";
import type { ActionRunContext, StepOutcome } from "./registry.js";

// Creates happen once per run step (spec 080, R8, SC-008). A step that made its item and then lost its job
// (the run resumed) finds the row WorkflowStepEffect keeps for (runId, stepId) and returns that item instead of
// making another. The services that create do not take a transaction, so the effect row is written after the
// service returns: a failure to write it is reported and does not fail the step (the rule effects-once.test.ts
// keeps), because a temporary error there would retry the job and repeat the create.

/** The outcome of a step whose item already exists (the run resumed), or null when the step has not made one. */
export async function priorEffect(ctx: ActionRunContext, outputKey: string): Promise<StepOutcome | null> {
  const prior = await ctx.prisma.workflowStepEffect.findUnique({
    where: { runId_stepId: { runId: ctx.source.runId, stepId: ctx.stepId } },
  });
  if (prior === null) return null;
  return {
    status: "succeeded",
    details: { [outputKey]: prior.itemId, reused: true },
    outputs: { [outputKey]: prior.itemId },
  };
}

/** Records the item this step made, so a retry of the step returns it and makes nothing. */
export async function recordEffect(ctx: ActionRunContext, itemKind: string, itemId: string): Promise<void> {
  try {
    await ctx.prisma.workflowStepEffect.create({
      data: { runId: ctx.source.runId, stepId: ctx.stepId, itemKind, itemId },
    });
  } catch (err) {
    reportError(err, {
      tags: { area: "workflow-effects", reason: "record-effect" },
      extra: { runId: ctx.source.runId, stepId: ctx.stepId, itemKind, itemId },
    });
  }
}
