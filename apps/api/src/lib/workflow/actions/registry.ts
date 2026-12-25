import type { PrismaClient } from "@prisma/client";
import type { workflowV2 } from "@axon/shared-types";
import type { ChainStop, EventOrigin, WorkflowJobEvent } from "../../../services/workflow/events.js";
import type { ApprovedAuthority } from "../../../services/workflow/approved-authority.js";
import type { RunContext } from "../context.js";

// The action registry (spec 080, T024, R6). One module per action type holds the
// three things a step needs:
//
// - `authority`: can the owner do this step? A step the owner cannot do is failed
//   with that reason. The check runs at run time, before `run`.
// - `plan`: what a dry run would do. Not called by the runner yet.
// - `run`: does the step, through the normal services, as the owner.
//
// No module is written in this change. A step whose type has no module fails with
// "This action is not available yet". Later tasks register modules at start-up.

/** What a step did. `succeeded` and `skipped` both count as ok for the run status. */
export type StepOutcome = {
  status: "succeeded" | "failed" | "skipped";
  /** A plain sentence for the run history. Always with `failed` and `skipped`; with `succeeded` when somebody was left out. */
  plainReason?: string;
  details?: Record<string, unknown>;
  /** Values later steps can read as `steps.<stepId>.<key>`. */
  outputs?: Record<string, unknown>;
  /** True when a retry could succeed (a timeout, a 5xx). Retries arrive in a later change. */
  temporary?: boolean;
  /**
   * Rules this step's change would have started, but the chain stopped (R4, contracts/events.md rule 3).
   * The runner names each rule's workflow and records the note on the step, so the causing run shows it.
   */
  chainStopped?: ChainStop[];
};

/**
 * Why a step may not run. `capability`: the owner lacks a right, so an admin could lift it by approving the
 * step. `boundary`: no approval can lift it (a target outside the workspace, settings that do not parse, a
 * project or space the owner cannot see, a missing item).
 */
export type RefusalKind = "capability" | "boundary";

export type Authority =
  | { allowed: true }
  | { allowed: false; reason: string; requirement: string; kind: RefusalKind };

/**
 * Whose authority a step uses: the workflow owner, in the workspace the rule belongs to. `trigger` is the
 * rule's trigger, when the caller knows it: a step whose permission depends on the item the trigger names
 * (space_entry.set_field: the space the trigger watches) checks that space. Unset, such a check is left to the run.
 */
export type OwnerContext = {
  prisma: PrismaClient;
  ownerId: string;
  workspaceId: string;
  trigger?: workflowV2.RuleTrigger;
};

/**
 * Where a step's change came from, passed to the services so the activity log and
 * notifications can say "by workflow <name>", and so the change's events carry the right
 * chain. `origin` is THIS run's own origin (contracts/events.md rule 3): the workflow, rule
 * and run that made the change, with `chain` ending in this workflow and `depth` 1 for a
 * top-level run. The origin that started this run, if any, is `ActionRunContext.causedBy`.
 */
export type ActionSource = {
  kind: "workflow";
  workflowId: string;
  workflowName: string;
  runId: string;
  ruleId: string;
  origin: EventOrigin;
};

export type ActionRunContext = {
  prisma: PrismaClient;
  /** The run's values and resolver inputs (context.ts). */
  context: RunContext;
  /**
   * The step's config after rendering and parsing with the catalogue's schema. Each
   * templated field is already rendered with the escape its descriptor declares
   * (fields.ts `escape`: HTML for an email body, JSON for a payload, none otherwise),
   * and over-long text is already cut to its schema's maximum length. A module uses
   * these values as they are and does not render templates itself.
   */
  config: unknown;
  /**
   * The step's config as written, before any placeholder was rendered. Kept for audit
   * and for reading the unrendered text. Do not render it again: `config` is the
   * escaped, cut value.
   */
  rawConfig: Readonly<Record<string, unknown>>;
  source: ActionSource;
  /**
   * The origin of the change that started this run, or null for a top-level run. Only the
   * run's own origin (`source.origin`) goes on the changes it makes; this is for auditing
   * the chain and for anything that must see the cause.
   */
  causedBy: EventOrigin | null;
  /**
   * The event that started the run, as the job carries it. `workflow.run` enqueues the target
   * workflow's rules with this same event. The runner sets it for every step.
   */
  event: WorkflowJobEvent;
  ownerId: string;
  workspaceId: string;
  stepId: string;
  /**
   * Set when an admin approved this step (T088, R6): the step runs with the approved authority, so the
   * module passes it to the services it calls. Unset for a step the owner may do on their own.
   */
  approvedAuthority?: ApprovedAuthority;
};

export type ActionModule = {
  type: string;
  authority: (owner: OwnerContext, config: unknown) => Promise<Authority>;
  plan: (ctx: ActionRunContext) => Promise<StepOutcome>;
  run: (ctx: ActionRunContext) => Promise<StepOutcome>;
};

const modules = new Map<string, ActionModule>();

/** Registers a module. A second module for the same type is a bug, so it throws. */
export function registerActionModule(module: ActionModule): void {
  if (modules.has(module.type)) {
    throw new Error(`action module already registered: ${module.type}`);
  }
  modules.set(module.type, module);
}

/** Removes a module. Tests use it to put back what they registered. */
export function unregisterActionModule(type: string): void {
  modules.delete(type);
}

/** The module for an action type, or undefined when none is registered. */
export function getActionModule(type: string): ActionModule | undefined {
  return modules.get(type);
}
