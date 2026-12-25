import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { assigneeRefusal, updateTask } from "../../../services/task.service.js";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { CANNOT_EDIT, dryRunOutcome, failed, itemTaskFor, ownerHolds, serviceFailure } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// task.assign_round_robin (catalogue "Task actions", R17): edit_tasks covering the task. The assignee is the next
// ACTIVE member of the configured list after the person the step last assigned (WorkflowRoundRobin, keyed by the
// rule and the step). A listed person who can be given no task (left the workspace, or a role
// that shows no projects) is skipped; the turn goes on from them.
//
// Two runs must never take the same turn. The turn is claimed first, with a compare-and-set on `lastUserId` (the
// row changes only if it still holds the value this run read). The claim is then recorded as the step's effect
// (WorkflowStepEffect, keyed by runId and stepId), so a retry of the step assigns the person the claim named and
// does not claim another turn. If the assignment fails, the claim is given back and its effect removed.
//
// The effect has two fields for this: `itemId` is the person the claim named, and `itemKind` is
// `round_robin:<previous>`, the turn the claim replaced (empty when there was none). The previous turn is needed
// to give the claim back exactly, on a retry too.

const Config = z.object({ userIds: z.array(IdSchema).min(2).max(50) });

const NONE_ACTIVE = "None of the members in turn can be given a task: they left the workspace, or their role shows no projects";
const LOST_RACE = "The turn in rotation kept moving, so no member could be picked; the step can run again";
const CLAIM_ATTEMPTS = 5;
const EFFECT_KIND = "round_robin";

type Key = { ruleId: string; stepId: string };
type Claim = { picked: string; previous: string | null };
type ClaimResult = Claim | { reason: string };

function effectKindOf(previous: string | null): string {
  return `${EFFECT_KIND}:${previous ?? ""}`;
}

function previousOf(itemKind: string): string | null {
  const previous = itemKind.slice(EFFECT_KIND.length + 1);
  return previous === "" ? null : previous;
}

/** The next active member after `last` in the list (the list's own order), or null when none is active. */
async function nextActive(
  prisma: PrismaClient,
  workspaceId: string,
  userIds: readonly string[],
  last: string | null,
): Promise<string | null> {
  const active = new Set<string>();
  for (const userId of userIds) {
    if ((await assigneeRefusal(prisma, workspaceId, userId)) === null) active.add(userId);
  }
  // indexOf gives -1 for a person no longer in the list, so the turn starts at the top of the list.
  const start = last === null ? 0 : userIds.indexOf(last) + 1;
  for (let step = 0; step < userIds.length; step++) {
    const userId = userIds[(start + step) % userIds.length];
    if (userId !== undefined && active.has(userId)) return userId;
  }
  return null;
}

/** Moves the turn from `expected` to `next`. Returns false when another run moved it first. */
async function advance(
  prisma: PrismaClient,
  key: Key,
  state: { exists: boolean; expected: string | null },
  next: string,
): Promise<boolean> {
  if (!state.exists) {
    try {
      await prisma.workflowRoundRobin.create({ data: { ...key, lastUserId: next } });
      return true;
    } catch (err) {
      // Another run created the row first: that is a lost race, and the caller reads again.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
      throw err;
    }
  }
  const moved = await prisma.workflowRoundRobin.updateMany({
    where: { ...key, lastUserId: state.expected },
    data: { lastUserId: next },
  });
  return moved.count === 1;
}

/** The stored turn, read fresh: whether the row exists, and the person it names. */
async function readTurn(prisma: PrismaClient, key: Key): Promise<{ exists: boolean; expected: string | null }> {
  const row = await prisma.workflowRoundRobin.findUnique({ where: { ruleId_stepId: key } });
  return { exists: row !== null, expected: row?.lastUserId ?? null };
}

/** Claims the next turn from the stored rotation. Returns the reason instead when nobody is active, or the race was lost too often. */
async function claimTurn(ctx: ActionRunContext, key: Key, userIds: readonly string[]): Promise<ClaimResult> {
  for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt++) {
    const state = await readTurn(ctx.prisma, key);
    const picked = await nextActive(ctx.prisma, ctx.workspaceId, userIds, state.expected);
    if (picked === null) return { reason: NONE_ACTIVE };
    if (await advance(ctx.prisma, key, state, picked)) return { picked, previous: state.expected };
  }
  return { reason: LOST_RACE };
}

/**
 * Gives a claimed turn back and removes the step's effect, when the assignment that claimed it did not happen. The
 * turn is restored only if it still names the claimed person (compare-and-set). Best effort: the rotation is not the
 * assignment, and a failure here must not hide the error that caused the give-back.
 */
async function giveBack(ctx: ActionRunContext, key: Key, claim: Claim): Promise<void> {
  await ctx.prisma.workflowRoundRobin
    .updateMany({ where: { ...key, lastUserId: claim.picked }, data: { lastUserId: claim.previous } })
    .catch(() => undefined);
  await ctx.prisma.workflowStepEffect
    .deleteMany({ where: { runId: ctx.source.runId, stepId: ctx.stepId, itemId: claim.picked } })
    .catch(() => undefined);
}

/**
 * The person this step assigns. A retry of the step (its effect exists) reuses the person the first attempt
 * claimed, and does not claim another turn. A claimed person who has left since is given back, and the turn is
 * claimed again. A new claim is recorded as the step's effect; if that write fails the claim is given back, so a
 * retry claims afresh rather than finding a claim nobody recorded.
 */
async function claimForStep(ctx: ActionRunContext, key: Key, userIds: readonly string[]): Promise<ClaimResult> {
  const prior = await ctx.prisma.workflowStepEffect.findUnique({
    where: { runId_stepId: { runId: ctx.source.runId, stepId: ctx.stepId } },
  });
  if (prior !== null && prior.itemKind.startsWith(`${EFFECT_KIND}:`)) {
    const reused: Claim = { picked: prior.itemId, previous: previousOf(prior.itemKind) };
    if ((await assigneeRefusal(ctx.prisma, ctx.workspaceId, reused.picked)) === null) return reused;
    await giveBack(ctx, key, reused);
  }

  const claim = await claimTurn(ctx, key, userIds);
  if (!("picked" in claim)) return claim;
  try {
    await ctx.prisma.workflowStepEffect.create({
      data: {
        runId: ctx.source.runId,
        stepId: ctx.stepId,
        itemKind: effectKindOf(claim.previous),
        itemId: claim.picked,
      },
    });
  } catch (err) {
    await giveBack(ctx, key, claim);
    throw err;
  }
  return claim;
}

async function assignInTurn(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const found = await itemTaskFor(ctx, "edit_tasks");
  if (!found.ok) return found.outcome;
  const taskId = found.value.id;
  const key: Key = { ruleId: ctx.source.ruleId, stepId: ctx.stepId };

  if (dry) {
    const state = await readTurn(ctx.prisma, key);
    const picked = await nextActive(ctx.prisma, ctx.workspaceId, config.userIds, state.expected);
    if (picked === null) return failed(NONE_ACTIVE);
    return dryRunOutcome({ taskId, assigneeId: picked });
  }

  const claim = await claimForStep(ctx, key, config.userIds);
  if (!("picked" in claim)) return failed(claim.reason);

  let result: Awaited<ReturnType<typeof updateTask>>;
  try {
    result = await updateTask(ctx.prisma, taskId, ctx.ownerId, { assigneeId: claim.picked }, { source: ctx.source });
  } catch (err) {
    await giveBack(ctx, key, claim);
    throw err;
  }
  if ("error" in result) {
    await giveBack(ctx, key, claim);
    return serviceFailure(result.error);
  }
  return {
    status: "succeeded",
    details: { taskId, assigneeId: claim.picked },
    chainStopped: result.publish.chainStopped,
  };
}

async function authorityFor(owner: OwnerContext, config: unknown): Promise<Authority> {
  const held = await ownerHolds(owner, "edit_tasks", CANNOT_EDIT);
  if (!held.allowed) return held;
  if (readConfig(Config, config) === null) {
    return { allowed: false, reason: SETTINGS_INVALID, requirement: "edit_tasks", kind: "boundary" };
  }
  return { allowed: true };
}

export const taskAssignRoundRobin: ActionModule = {
  type: "task.assign_round_robin",
  authority: authorityFor,
  plan: (ctx) => assignInTurn(ctx, true),
  run: (ctx) => assignInTurn(ctx, false),
};
