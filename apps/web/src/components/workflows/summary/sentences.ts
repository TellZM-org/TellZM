import { workflowV2 } from "@axon/shared-types";
import { isActionType, type ConditionGroup, type RuleInput, type Step } from "../canvas/model";

// The read-only summary's words (spec 080, T053). Every sentence is built from the catalogue's
// own `describe()` text, so the summary and the settings never disagree about what a step does.
//
// Conditions are spelled out (brief 40b): "the project is Website and the priority is High". The
// words for a field come from the trigger's own condition fields; the words for a value come from
// the field's kind and, for a project or a person, from the `RuleNames` lookup the caller passes.

/** Names the ids a summary shows. Each returns undefined for an id it cannot name, and the sentence keeps a neutral word. */
export type RuleNames = workflowV2.DescribeNames;

/** What a condition needs to be worded: the trigger's field labels, and the names of its ids. */
export type SentenceContext = {
  fields: readonly { path: string; label: string }[];
  names?: RuleNames;
};

const NO_CONTEXT: SentenceContext = { fields: [] };

/** A condition, or a group nested inside one. */
type ConditionItem = ConditionGroup["items"][number];
type Condition = Extract<ConditionItem, { op: string }>;

/** How many conditions a sentence spells out before it says "and N more". */
const SPELLED_OUT = 3;

// The status and priority words are the settings' own labels (PickerField's standard statuses and the
// priority names). The describers in shared-types keep the same list for the step text.
const STATUS_WORDS: Readonly<Record<string, string>> = {
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

const PRIORITY_WORDS: Readonly<Record<string, string>> = {
  URGENT: "Urgent",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
  NONE: "None",
};

const OPERATOR_WORDS: Readonly<Record<string, string>> = {
  equals: "is",
  is: "is",
  not_equals: "is not",
  is_not: "is not",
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
  within_next_days: "is within the next",
  within_last_days: "is within the last",
  is_one_of: "is one of",
  is_not_one_of: "is not one of",
  contains_any: "contains any of",
  contains_all: "contains all of",
  includes: "includes",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  is_true: "is true",
  is_false: "is false",
  is_triggering_person: "is the person who made the change",
};

/** Operators that compare nothing, so no value is worded after them. */
const NO_VALUE_OPERATORS: readonly string[] = ["is_empty", "is_not_empty", "is_true", "is_false", "is_triggering_person"];

function lowerFirst(text: string): string {
  return text.replace(/^([A-Z])([a-z])/, (_match, first: string, second: string) => `${first.toLowerCase()}${second}`);
}

/** A code as words: "in_review" becomes "In review". */
function humanWords(code: string): string {
  const spaced = code.replace(/_/g, " ").trim();
  return spaced === "" ? code : `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

/** "a", "a and b", "a, b and c"; `connector` is "and" or "or". */
function listWords(parts: readonly string[], connector: "and" | "or"): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} ${connector} ${parts[parts.length - 1] ?? ""}`;
}

/** The path without its entity prefix: "task.projectId" and "before.projectId" both give "projectId". */
function keyOf(path: string): string {
  return path.replace(/^(task|before|after)\./, "");
}

/** A field's words: its label from the trigger, in lower case ("Project" becomes "project"). */
function fieldWords(path: string, fields: SentenceContext["fields"]): string {
  const exact = fields.find((field) => field.path === path);
  const wildcard = fields.find((field) => field.path.endsWith(".*") && path.startsWith(field.path.slice(0, -1)));
  const found = exact ?? wildcard;
  if (found !== undefined) return found.label.toLowerCase();
  return humanWords(path.split(".").pop() ?? path).toLowerCase();
}

/** One value as words, read by the field it belongs to: a project by its name, a status by its label. */
function valueWordsOf(key: string, raw: string | number | boolean, names: RuleNames | undefined): string {
  const text = String(raw);
  if (key === "projectId") return names?.project?.(text) || "a project";
  if (key === "sectionId") return names?.section?.(text) || "a section";
  if (key === "assigneeId" || key === "creatorId") return names?.member?.(text) || "a person";
  if (key === "status") return STATUS_WORDS[text] ?? humanWords(text);
  if (key === "priority") return PRIORITY_WORDS[text] ?? humanWords(text);
  return text;
}

/** The value of a condition as words. A list reads with "or" (and with "and" for "between" and "contains all"). */
function conditionValueWords(condition: Condition, names: RuleNames | undefined): string {
  const key = keyOf(condition.field);
  const value = condition.value;
  if (value === null) return "nothing";
  if (Array.isArray(value)) {
    const connector = condition.op === "between" || condition.op === "contains_all" ? "and" : "or";
    return listWords(
      value.map((item) => valueWordsOf(key, item, names)),
      connector,
    );
  }
  return valueWordsOf(key, value, names);
}

/** One condition in words: "the project is Website", "the due date is empty". */
function conditionPhrase(item: Condition, context: SentenceContext): string {
  const field = fieldWords(item.field, context.fields);
  const operator = OPERATOR_WORDS[item.op] ?? humanWords(item.op).toLowerCase();
  if (NO_VALUE_OPERATORS.includes(item.op)) return `the ${field} ${operator}`;
  const days = item.op === "within_next_days" || item.op === "within_last_days" ? " days" : "";
  return `the ${field} ${operator} ${conditionValueWords(item, context.names)}${days}`;
}

function itemPhrase(item: ConditionItem, context: SentenceContext): string {
  if ("op" in item) return conditionPhrase(item, context);
  const count = item.items.length;
  return `a group of ${count} ${count === 1 ? "condition" : "conditions"}`;
}

/**
 * The conditions of a group in words. The first three are spelled out, then "and N more". The
 * connector is "and" for all, "or" for any.
 */
export function conditionsWords(group: ConditionGroup, context: SentenceContext = NO_CONTEXT): string {
  const connector = group.match === "any" ? "or" : "and";
  const phrases = group.items.map((item) => itemPhrase(item, context));
  const shown = phrases.slice(0, SPELLED_OUT);
  const more = phrases.length - shown.length;
  if (more > 0) return `${shown.join(", ")} ${connector} ${more} more`;
  return listWords(shown, connector);
}

/** "if the project is Website and the priority is High"; null when there are no conditions (the clause is then left out). */
export function conditionsClause(group: ConditionGroup, context: SentenceContext = NO_CONTEXT): string | null {
  if (group.items.length === 0) return null;
  return `if ${conditionsWords(group, context)}`;
}

/** "wait 2 days", "wait 1 hour". */
export function waitSentence(duration: workflowV2.WaitDuration): string {
  const unit = duration.amount === 1 ? duration.unit.replace(/s$/, "") : duration.unit;
  return `wait ${duration.amount} ${unit}`;
}

/** One step in words. A branch reads "if …, then …, otherwise …". */
export function stepSentence(step: Step, context: SentenceContext = NO_CONTEXT): string {
  if (step.kind === "wait") return waitSentence(step.duration);
  if (step.kind === "action") {
    if (!isActionType(step.type)) return "a step that is not chosen yet";
    return lowerFirst(workflowV2.ACTIONS[step.type].describe(step.config, context.names));
  }
  const condition = conditionsClause(step.conditions, context);
  const head = condition === null ? "" : `${condition}, `;
  return `${head}then ${stepList(step.then, context)}, otherwise ${stepList(step.else, context)}`;
}

/** Steps in order, each after "then"; an empty list reads "nothing". */
export function stepList(steps: readonly Step[], context: SentenceContext = NO_CONTEXT): string {
  if (steps.length === 0) return "nothing";
  return steps.map((step) => stepSentence(step, context)).join(", then ");
}

/** The whole rule: "When …, if …, then …". The trigger's own describe() opens the sentence. */
export function ruleSentence(rule: RuleInput, names?: RuleNames): string {
  const definition = workflowV2.TRIGGERS[rule.trigger.type];
  const trigger = definition.describe(rule.trigger.config, names);
  const context: SentenceContext = { fields: definition.conditionFields(rule.trigger.config), names };
  const condition = conditionsClause(rule.conditions, context);
  const middle = condition === null ? "" : `, ${condition}`;
  return `${trigger}${middle}, then ${stepList(rule.steps, context)}.`;
}

/** Why a rule is paused, in words. Null when it is not paused. */
export function pausedText(reason: string | null): string | null {
  if (reason === null) return null;
  if (reason === "owner_left") return "Paused: the owner left";
  if (reason === "repeated_failures") return "Paused: repeated failures";
  if (reason === "plan") return "Paused: plan limit";
  return `Paused: ${reason.replace(/_/g, " ")}`;
}
