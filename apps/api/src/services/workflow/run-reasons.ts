// The run reasons the app writes on purpose (spec 080, fix round 17b, item 1).
//
// A run's stored `error` is what the run history shows as the reason a run ended. The runner, the
// schedule sweep and the cancel write these texts; anything else stored there (a stack trace, a
// message from a library) must never reach the people who read the history, so `runReasonOf` maps it
// to the generic line. Every text the app writes into `WorkflowRun.error` is listed here, and the
// runner and the sweep take their texts from this module.

/** What a run that failed for an unknown reason reads as. */
export const RUN_FAILED_GENERIC = "This run failed.";

/** A step or run that failed for a reason the app did not name. */
export const GENERIC_FAILURE = "Something went wrong";
/** The run's item was deleted before the run read it. */
export const MISSING_ITEM = "The item no longer exists";
export const RULE_DELETED = "The rule was deleted before this run finished";
export const RULE_OFF = "The rule was turned off before this run finished";
export const WORKFLOW_OFF = "The workflow was turned off before this run finished";
export const RULE_PAUSED = "The rule was paused before this run finished";
export const RULE_NOT_CONVERTED = "The rule was not converted before this run finished";
export const TRIGGER_CHANGED = "The rule's trigger was changed before this run finished";
export const OTHER_WORKSPACE = "The event does not belong to this rule's workspace";
export const OTHER_PROJECT = "The event is outside this rule's project";
export const DEFINITION_UNREADABLE = "The rule's definition could not be loaded before this run finished";
/** The item of a run was deleted while the run waited (a wait step, T121). */
export const ITEM_DELETED = "The item was deleted before this run finished";
/** The owner of a run is no longer an active member when the run would act (T121). */
export const OWNER_INACTIVE = "The owner is no longer an active member";
/** The run is about something of a project the owner cannot open (spec 086). It is skipped: nothing is evaluated or done. */
export const OWNER_CANNOT_OPEN = "The workflow's owner cannot open this project";

/** A cancel writes "cancelled by <name>"; the name is the canceller's own. */
export const CANCELLED_BY_PREFIX = "cancelled by ";

const KNOWN_REASONS: ReadonlySet<string> = new Set([
  GENERIC_FAILURE,
  MISSING_ITEM,
  RULE_DELETED,
  RULE_OFF,
  WORKFLOW_OFF,
  RULE_PAUSED,
  RULE_NOT_CONVERTED,
  TRIGGER_CHANGED,
  OTHER_WORKSPACE,
  OTHER_PROJECT,
  DEFINITION_UNREADABLE,
  ITEM_DELETED,
  OWNER_INACTIVE,
  OWNER_CANNOT_OPEN,
]);

/**
 * The reason a run shows for its stored `error`: the text itself when the app wrote it, the generic
 * line for any other stored text, and null when the run stored no text.
 */
export function runReasonOf(stored: string | null): string | null {
  if (stored === null) return null;
  if (KNOWN_REASONS.has(stored) || stored.startsWith(CANCELLED_BY_PREFIX)) return stored;
  return RUN_FAILED_GENERIC;
}
