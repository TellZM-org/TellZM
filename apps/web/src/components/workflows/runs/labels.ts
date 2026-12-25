import { workflowV2 } from "@axon/shared-types";

// The words the run history and the test panel show for the server's codes (spec 080, FR-029).
// People read these, not the enum values, so every code has a label here.

/** Whether a value (from a URL or a Combobox) is one of the run statuses the server knows. */
export function isRunStatus(value: string): value is workflowV2.RunStatus {
  return (workflowV2.RUN_STATUSES as readonly string[]).includes(value);
}

/** Every status a run row can show, including `RUNNING` (a run still in progress). */
export const RUN_STATUS_LABEL: Record<workflowV2.RunListStatus, string> = {
  SUCCESS: "Ran",
  PARTIAL: "Partly ran",
  FAILED: "Failed",
  NOT_MATCHED: "Did not match",
  WAITING: "Waiting",
  CANCELLED: "Cancelled",
  PAUSED_PLAN: "Paused by plan",
  SKIPPED: "Skipped",
  RUNNING: "Running",
};

/** The badge colours of a run status (the design tokens of the app, as in the old history table). */
export const RUN_STATUS_TONE: Record<workflowV2.RunListStatus, string> = {
  SUCCESS: "bg-success/10 text-success",
  PARTIAL: "bg-warning/10 text-warning",
  FAILED: "bg-danger/10 text-danger",
  NOT_MATCHED: "bg-surface-2 text-text-muted",
  WAITING: "bg-info/10 text-info",
  CANCELLED: "bg-surface-2 text-text-muted",
  PAUSED_PLAN: "bg-warning/10 text-warning",
  SKIPPED: "bg-surface-2 text-text-muted",
  RUNNING: "bg-info/10 text-info",
};

export const STEP_STATUS_LABEL: Record<workflowV2.StepResultStatus, string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  waiting: "Waiting",
  cancelled: "Cancelled",
};

export const TEST_STEP_LABEL: Record<workflowV2.TestStepStatus, string> = {
  would_succeed: "Would succeed",
  would_fail: "Would fail",
  would_wait: "Would wait",
};

/** The condition operators in words. Every operator the server offers has an entry. */
export const OPERATOR_WORDS: Record<workflowV2.ConditionOperator, string> = {
  equals: "is",
  not_equals: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  matches_pattern: "matches",
  greater_than: "is greater than",
  less_than: "is less than",
  between: "is between",
  on: "is on",
  before: "is before",
  after: "is after",
  within_next_days: "is within the next days",
  within_last_days: "is within the last days",
  is: "is",
  is_not: "is not",
  is_one_of: "is one of",
  is_not_one_of: "is not one of",
  contains_any: "contains any of",
  contains_all: "contains all of",
  is_triggering_person: "is the person who made the change",
  is_true: "is true",
  is_false: "is false",
  includes: "includes",
  is_empty: "is empty",
  is_not_empty: "is not empty",
};

/** A value as people read it: lists comma-separated, empty as "nothing", other values as text. */
export function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "nothing";
  if (Array.isArray(value)) return value.length === 0 ? "nothing" : value.map(formatValue).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** "2 min", "1.4 s", or "—" while the run is still going (durationMs is null then). */
export function formatDuration(ms: number | null): string {
  if (ms === null) return "\u2014";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Who or what caused the run: the person, the workflow whose change started it, or the system. */
export function causeOf(run: Pick<workflowV2.RunListItem, "actor" | "causedByWorkflow">): string {
  if (run.actor !== null) return run.actor.name;
  if (run.causedByWorkflow !== undefined) return `Workflow ${run.causedByWorkflow.name}`;
  return "System";
}
