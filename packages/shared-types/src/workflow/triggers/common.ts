import { z } from "zod";
import type { ConditionField, ConditionFieldKind } from "../fields.js";

// Shared pieces of the trigger definitions (spec 080, contracts/catalogue.md "Notation").
//
// A trigger's condition fields are typed paths. Its placeholders are the same
// paths, without the `changed` list (a list of keys, not a value). The save check
// also accepts the common placeholders (`workflow.name`, `item.url`, `actor.name`,
// `assignee.name`), so they are not repeated here.

export const IdSchema = z.string().min(1).max(64);

export const StatusSchema = z.string().min(1).max(64);

export const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] as const;

export const PrioritySchema = z.enum(PRIORITIES);

/** For triggers with no settings. */
export const NoConfigSchema = z.object({});

// ─── Describe words (brief 40b) ──────────────────────────────────────
//
// `describe` texts show labels, not codes: "In review", "High". A describer that is given a
// `DescribeNames` lookup also names the ids it shows; a lookup that cannot name an id returns
// undefined, and the describer keeps a neutral word ("a project", "a section").

/** Lookups that name the ids a describe text shows. Each returns undefined for an id it cannot name. */
export type DescribeNames = {
  project?: (id: string) => string | undefined;
  section?: (id: string) => string | undefined;
  member?: (id: string) => string | undefined;
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

const PRIORITY_LABELS: Readonly<Record<string, string>> = {
  URGENT: "Urgent",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
  NONE: "None",
};

/** A code as words: "in_review" becomes "In review". */
export function humanWords(code: string): string {
  const spaced = code.replace(/_/g, " ").trim();
  return spaced === "" ? code : `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

/** The label of a task status: "done" becomes "Done", a project's own status is spelled out from its code. */
export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? humanWords(status);
}

/** The label of a priority: "HIGH" becomes "High". */
export function priorityLabel(priority: string): string {
  return PRIORITY_LABELS[priority] ?? humanWords(priority);
}

/** The name of an id from a lookup, or the neutral word when the lookup cannot name it. */
export function nameOf(lookup: ((id: string) => string | undefined) | undefined, id: string, neutral: string): string {
  const name = lookup?.(id);
  return name === undefined || name === "" ? neutral : name;
}

type TaskFieldSpec = { key: string; label: string; kind: ConditionFieldKind };

/** The task fields of contracts/catalogue.md, without `actor.id` and the custom fields. */
const TASK_FIELD_SPECS: readonly TaskFieldSpec[] = [
  { key: "title", label: "Title", kind: "text" },
  { key: "status", label: "Status", kind: "choice" },
  { key: "priority", label: "Priority", kind: "choice" },
  { key: "assigneeId", label: "Assignee", kind: "person" },
  { key: "creatorId", label: "Creator", kind: "person" },
  { key: "dueDate", label: "Due date", kind: "date" },
  { key: "startDate", label: "Start date", kind: "date" },
  { key: "projectId", label: "Project", kind: "choice" },
  { key: "sectionId", label: "Section", kind: "choice" },
  { key: "tags", label: "Tags", kind: "list" },
  { key: "isSubtask", label: "Is a subtask", kind: "boolean" },
];

/**
 * The condition fields of a task trigger. A change trigger also offers the
 * task's values before and after the change, and the list of changed fields.
 * `task.customFields.*` stands for every custom field; the canvas substitutes
 * the one the person picks.
 */
export function taskConditionFields(change: boolean): ConditionField[] {
  const current: ConditionField[] = [
    ...TASK_FIELD_SPECS.map((spec) => ({ path: `task.${spec.key}`, label: spec.label, kind: spec.kind })),
    { path: "task.customFields.*", label: "Custom field", kind: "text" },
    { path: "actor.id", label: "Person who made the change", kind: "person" },
  ];
  if (!change) return current;
  return [
    ...current,
    ...TASK_FIELD_SPECS.map((spec) => ({ path: `before.${spec.key}`, label: `Before: ${spec.label}`, kind: spec.kind })),
    { path: "before.customFields.*", label: "Before: custom field", kind: "text" },
    ...TASK_FIELD_SPECS.map((spec) => ({ path: `after.${spec.key}`, label: `After: ${spec.label}`, kind: spec.kind })),
    { path: "after.customFields.*", label: "After: custom field", kind: "text" },
    { path: "changed", label: "Changed fields", kind: "changed" },
  ];
}

/** The placeholder paths for a list of condition fields. */
export function placeholdersOf(fields: readonly ConditionField[]): string[] {
  return fields.filter((field) => field.kind !== "changed").map((field) => field.path);
}

/**
 * The condition fields and placeholders of a trigger, from one list. Each call
 * returns fresh copies, so a caller cannot change the catalogue by editing them.
 */
export function surface(fields: readonly ConditionField[]): {
  conditionFields: () => ConditionField[];
  placeholders: () => string[];
} {
  return {
    conditionFields: () => fields.map((field) => ({ ...field })),
    placeholders: () => placeholdersOf(fields),
  };
}

/** The surface of a task trigger; `change` adds the before/after values and the changed list. */
export function taskSurface(change: boolean): ReturnType<typeof surface> {
  return surface(taskConditionFields(change));
}
