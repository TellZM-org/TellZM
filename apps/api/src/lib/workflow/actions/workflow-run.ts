import { z } from "zod";
import { workflowRulesQueue } from "../../queues.js";
import { hasCapability } from "../../../services/permission-resolver.service.js";
import { MAX_CHAIN_DEPTH, RUN_JOB_NAME, RUN_JOB_OPTIONS, fitEvent } from "../../../services/workflow/events.js";
import { workflowJobId } from "../job-ids.js";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { failed } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// workflow.run (catalogue "Other actions"): runs another workflow of this workspace in reply to the
// event that started this run.
//
// Every active, not-paused, schemaVersion-2 rule of the target is enqueued with the current event,
// whatever its trigger type and whatever its runOnWorkflowChanges (ruling, spec 080 delta 10a). The
// runner still evaluates each rule's conditions.
//
// The origin: `ctx.source.origin` is THIS run's own origin (its workflow, rule, run, the chain ending
// in this workflow, and this run's depth). The jobs carry it as the origin of the change that causes
// their run, so the target's run adds its own hop. A target already in that chain is a loop; a change
// at the depth limit starts no run (the same rule the publisher applies, contracts/events.md rule 3).
//
// Borrowed authority (research R6): the target runs under its own owner's authority, so it runs only
// when the target has the same owner as this workflow. Job ids name the step, so a re-run of the step
// adds nothing new.

const Config = z.object({ workflowId: IdSchema });

const OTHER_OWNER = "This workflow can only run workflows with the same owner";
const OTHER_PROJECT = "That workflow is for another project, so it does not run for this change";

async function chain(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  // The target must be an active workflow of this workspace: an inactive one runs nothing.
  const target = await ctx.prisma.workflow.findFirst({
    where: { id: config.workflowId, workspaceId: ctx.workspaceId, isActive: true },
    select: { id: true, ownerId: true, projectId: true },
  });
  if (target === null) return failed("That workflow is not in this workspace or is switched off");

  // Borrowed authority: the target must have this workflow's owner (research R6).
  if (target.ownerId !== ctx.ownerId) return failed(OTHER_OWNER);
  // Project scope: a project's workflow runs only for changes in its own project.
  if (target.projectId !== null && target.projectId !== (ctx.event.projectId ?? null)) {
    return { status: "skipped", plainReason: OTHER_PROJECT, details: { workflowId: config.workflowId } };
  }

  // This run's own origin. Its chain already ends in this workflow, so a target in it is a loop.
  const own = ctx.source.origin;
  if (own.chain.includes(config.workflowId)) {
    return failed("That workflow is already in this chain, so running it again would loop", {
      code: "WORKFLOW_CHAIN_LOOP",
      workflowId: config.workflowId,
    });
  }
  if (own.depth >= MAX_CHAIN_DEPTH) {
    return failed("The chain is already too deep to run another workflow", { code: "CHAIN_TOO_DEEP", depth: own.depth });
  }

  // Every eligible rule of the target: active, not paused, converted. The trigger type and
  // runOnWorkflowChanges are not checked here (ruling 3). The dry run makes the same check, so a
  // target with no rule to run is skipped in the test as it is in the run (R16).
  const targetRules = await ctx.prisma.workflowRule.findMany({
    where: {
      workflowId: config.workflowId,
      isActive: true,
      pausedReason: null,
      schemaVersion: 2,
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (targetRules.length === 0) {
    return {
      status: "skipped",
      plainReason: "That workflow has no active rule to run",
      details: { workflowId: config.workflowId },
    };
  }
  if (dry) {
    return { status: "succeeded", details: { dryRun: true, workflowId: config.workflowId, queued: targetRules.length, depth: own.depth } };
  }

  const event = fitEvent(ctx.event);
  const jobs = targetRules.map((rule) => ({
    name: RUN_JOB_NAME,
    data: { ruleId: rule.id, eventId: ctx.event.eventId, event, origin: own },
    opts: {
      jobId: workflowJobId("via", rule.id, ctx.event.eventId, ctx.source.runId, ctx.stepId),
      ...RUN_JOB_OPTIONS,
    },
  }));
  await workflowRulesQueue.addBulk(jobs);

  return { status: "succeeded", details: { workflowId: config.workflowId, queued: jobs.length, depth: own.depth } };
}

export const workflowRun: ActionModule = {
  type: "workflow.run",
  authority: async (owner: OwnerContext, config): Promise<Authority> => {
    const target = readConfig(Config, config);
    if (target === null) return { allowed: false, reason: SETTINGS_INVALID, requirement: "manage_workflows", kind: "boundary" };
    const workflow = await owner.prisma.workflow.findFirst({
      where: { id: target.workflowId, workspaceId: owner.workspaceId },
      select: { id: true, ownerId: true },
    });
    if (workflow === null) {
      return { allowed: false, reason: "That workflow is not in this workspace", requirement: "manage_workflows", kind: "boundary" };
    }
    if (workflow.ownerId !== owner.ownerId) {
      return { allowed: false, reason: OTHER_OWNER, requirement: "manage_workflows", kind: "boundary" };
    }
    // Running a workflow is editing it, as far as the owner's rights go (workflow.service.ts canEdit).
    if (!(await hasCapability(owner.prisma, owner.ownerId, owner.workspaceId, "manage_workflows"))) {
      return {
        allowed: false,
        reason: "The workflow's owner cannot edit that workflow",
        requirement: "manage_workflows",
        kind: "capability",
      };
    }
    return { allowed: true };
  },
  plan: (ctx) => chain(ctx, true),
  run: (ctx) => chain(ctx, false),
};
