import type { PrismaClient } from "@prisma/client";
import { reportError } from "../instrument.js";

// What a run step has already done outside the run (spec 080, T092, R8). A `WorkflowStepEffect` row per
// (runId, stepId) records the item a step created, or the outbound message it queued. A step that runs
// again (its job was retried and the run resumes) reads the row first and does not repeat the effect.
//
// The row is written after the effect. Where the effect is a database write the module makes it in the
// same transaction (task create, see task-common.ts createOnce); elsewhere a crash between the effect and
// this write can repeat that one effect. Outbound jobs also carry a job id derived from the run and step,
// so a repeat while the first job is still queued is dropped by the queue.
//
// A step that sends one message per recipient records each recipient under `<stepId>#<userId>`.

export type RecordedEffect = { itemKind: string; itemId: string };

/** The effect key of one recipient of a step. */
export function recipientStep(stepId: string, userId: string): string {
  return `${stepId}#${userId}`;
}

/** The effect a step already recorded in this run, or null when it has none. */
export async function priorEffect(prisma: PrismaClient, runId: string, stepId: string): Promise<RecordedEffect | null> {
  const row = await prisma.workflowStepEffect.findUnique({
    where: { runId_stepId: { runId, stepId } },
    select: { itemKind: true, itemId: true },
  });
  return row;
}

/** Records the effect of a step. A row already there is kept: the first effect of a step is the one that counts. */
export async function recordEffect(prisma: PrismaClient, runId: string, stepId: string, effect: RecordedEffect): Promise<void> {
  await prisma.workflowStepEffect.upsert({
    where: { runId_stepId: { runId, stepId } },
    create: { runId, stepId, itemKind: effect.itemKind, itemId: effect.itemId },
    update: {},
  });
}

/**
 * Records an effect that has already happened (the item is created, or the message is queued). A failure to
 * write the row is reported and does NOT fail the step: a temporary error here would retry the job, and the
 * retry would repeat an effect that is already done (SC-008). The cost is that a later retry of this same
 * step could repeat it; the report says so.
 */
export async function recordEffectAfter(
  prisma: PrismaClient,
  runId: string,
  stepId: string,
  effect: RecordedEffect,
): Promise<void> {
  try {
    await recordEffect(prisma, runId, stepId, effect);
  } catch (err) {
    reportError(err, {
      tags: { area: "workflow-effects", reason: "record-after-effect" },
      extra: { runId, stepId, itemKind: effect.itemKind, itemId: effect.itemId },
    });
  }
}
