import type { ConditionOperator, ConditionValue } from "./conditions.js";
import type { WorkflowItemKind } from "./events.js";
import type { TriggerType } from "./triggers/keys.js";

// Run and test shapes (spec 080, contracts/api.md "Runs and tests", R12, R16).
//
// These are the API's answers. Dates are ISO strings, because they cross the
// wire as JSON. The statuses are the database's enum values.

/** A run's status, as stored on `WorkflowRun`. `SKIPPED`: the workflow's owner cannot open the item, so nothing ran. */
export const RUN_STATUSES = [
  "SUCCESS",
  "PARTIAL",
  "FAILED",
  "NOT_MATCHED",
  "WAITING",
  "CANCELLED",
  "PAUSED_PLAN",
  "SKIPPED",
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

/** A step's status in a run's `steps` list (data-model.md "WorkflowRun"). */
export const STEP_RESULT_STATUSES = ["succeeded", "failed", "skipped", "waiting", "cancelled"] as const;

export type StepResultStatus = (typeof STEP_RESULT_STATUSES)[number];

/** A step's status in a dry run (contracts/api.md). */
export type TestStepStatus = "would_succeed" | "would_fail" | "would_wait";

export type RunItemRef = {
  kind: WorkflowItemKind;
  /** The reader cannot open the item (spec 086): the run stays in the list without names and values. */
  closed?: true;
  id: string | null;
  /** A task's title. Null when the item is not a task or no longer exists (a deleted task). */
  title: string | null;
  /** A task's project. Null when the item is not a task or no longer exists. */
  projectId: string | null;
  /** The project's slug, for the web to build the link from. Null when unknown. */
  projectSlug: string | null;
};

/**
 * A run's status as the list and detail show it. `RUNNING` is a run whose steps are still
 * executing (or whose job was lost); the filter takes only RUN_STATUSES, as the contract says.
 */
export type RunListStatus = RunStatus | "RUNNING";

export type RunListItem = {
  id: string;
  ruleId: string;
  ruleSummary: string;
  status: RunListStatus;
  /** Null for an old run that did not record its event. */
  eventType: TriggerType | null;
  item: RunItemRef;
  actor: { id: string; name: string } | null;
  causedByWorkflow?: { id: string; name: string };
  startedAt: string;
  /** Null while the run is waiting. */
  durationMs: number | null;
  /**
   * Why the run ended, in plain words, when it ended for a reason the app wrote (cancelled, the rule
   * was turned off, the item was gone). A run that failed for any other stored text reads
   * "This run failed.". Null when the run has no reason to show.
   */
  reason: string | null;
};

/** One condition as the run history shows it. `fieldLabel` is the field's name for people. */
export type RunConditionResult = {
  field: string;
  fieldLabel: string;
  op: ConditionOperator;
  expected: ConditionValue;
  actual: unknown;
  passed: boolean;
};

export type RunStepResult = {
  stepId: string;
  type: string;
  label: string;
  status: StepResultStatus;
  plainReason: string | null;
  details: Record<string, unknown> | null;
  attempt: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** Workflows this step's change did not start, because the chain ran too deep or looped (T087). */
  chainStopped?: { workflowName: string; reason: "depth" | "loop" }[];
};

export type RunDetail = RunListItem & {
  conditionResults: RunConditionResult[];
  steps: RunStepResult[];
  /** Set for a waiting run: when it resumes. */
  resumeAt?: string;
  definitionHash: string;
};

/** A step's dry-run answer. `plainReason` is set with `would_fail`. */
export type TestStepResult = {
  stepId: string;
  type: string;
  label: string;
} & (
  /** Set when the step would do nothing and says why (for example, no recipient is a member). */
  | { status: "would_succeed"; plainReason?: string }
  | { status: "would_wait" }
  | { status: "would_fail"; plainReason: string }
);

/** The answer to a dry run of an unsaved rule. Nothing is written. */
export type TestResult = {
  wouldRun: boolean;
  conditionResults: RunConditionResult[];
  steps: TestStepResult[];
  /** Set when the rule would not run and the reason is not a condition: the item does not match the trigger's settings. */
  reason?: string;
};
