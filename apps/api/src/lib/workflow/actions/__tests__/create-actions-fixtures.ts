import { prisma } from "../../../../__tests__/setup.js";
import type { RunContext } from "../../context.js";
import type { ActionRunContext } from "../registry.js";
import type { EventOrigin, WorkflowJobEvent } from "../../../../services/workflow/events.js";
import type { ApprovedAuthority } from "../../../../services/workflow/approved-authority.js";

// Fixtures for the create-style action modules (spec 080, T084-T086): a workflow, rule and run in one
// workspace, and the context a step of that run gets. Each test seeds its own rows (the global setup
// wipes the database before every test).

export const sfx = (): string => Math.random().toString(36).slice(2, 9);

export type RunIn = { workflowId: string; ruleId: string; runId: string };

/** A workflow owned by `ownerId` in `workspaceId`, with one rule and one run of it. */
export async function seedRunIn(workspaceId: string, ownerId: string): Promise<RunIn> {
  const workflow = await prisma.workflow.create({
    data: { workspaceId, name: "Under test", createdById: ownerId, ownerId },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      steps: [],
    },
  });
  const run = await prisma.workflowRun.create({
    data: { workflowId: workflow.id, ruleId: rule.id, eventId: `evt-${sfx()}`, eventType: "task.created" },
  });
  return { workflowId: workflow.id, ruleId: rule.id, runId: run.id };
}

/** The event a job carries: the item it names, the person who caused it, and no data. */
export function eventFor(
  workspaceId: string,
  actorId: string | null,
  item: WorkflowJobEvent["item"],
  type: WorkflowJobEvent["type"] = "task.created",
): WorkflowJobEvent {
  return { eventId: `evt-${sfx()}`, type, workspaceId, actorId, item, data: {} };
}

export type ContextOptions = {
  event: WorkflowJobEvent;
  /** Set when an admin approved the step (T088). */
  approvedAuthority?: ApprovedAuthority;
  /** The origin of the change that started the run (`causedBy`). Null for a top-level run. */
  origin?: EventOrigin | null;
  stepId?: string;
};

/**
 * The context a step runs with, as the runner builds it: the owner acts in `workspaceId`, `source.origin`
 * is this run's own origin (depth one more than the causing origin), and `config` is the parsed config.
 */
export function contextIn(
  run: RunIn,
  workspaceId: string,
  ownerId: string,
  config: unknown,
  options: ContextOptions,
): ActionRunContext {
  const causing = options.origin ?? null;
  const runContext: RunContext = {
    values: {},
    fields: [],
    timeZone: "UTC",
    actorId: options.event.actorId,
    item: { kind: options.event.item.kind, id: options.event.item.id },
    itemMissing: false,
  };
  return {
    prisma,
    context: runContext,
    config,
    rawConfig: {},
    source: {
      kind: "workflow",
      workflowId: run.workflowId,
      workflowName: "Under test",
      runId: run.runId,
      ruleId: run.ruleId,
      origin: {
        workflowId: run.workflowId,
        ruleId: run.ruleId,
        runId: run.runId,
        chain: [...(causing?.chain ?? []), run.workflowId],
        depth: (causing?.depth ?? 0) + 1,
      },
    },
    causedBy: causing,
    event: options.event,
    ownerId,
    workspaceId,
    stepId: options.stepId ?? "step-1",
    ...(options.approvedAuthority === undefined ? {} : { approvedAuthority: options.approvedAuthority }),
  };
}
