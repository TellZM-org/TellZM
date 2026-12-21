import type { TriggerType } from "./triggers/keys.js";

// The event a trigger matches (spec 080, contracts/events.md). The publisher in
// the API builds it after the write commits; the catalogue reads it in
// `matches(config, event)` and never writes it.
//
// Keys that the trigger definitions read from `data` (decided here, documented in
// each trigger file): `formId`, `spaceId`, `tableId`, `templateId`, `nodeId`,
// `subCalendarId`, `tagId`, `fieldId` (task custom field), `mentionedUserIds`,
// `days` (due-soon). `item.id` carries the page id, the webhook endpoint id and
// the item id for every other kind.
//
// space_entry.status_changed (triggers/space.ts): the publisher puts the status
// option value in `before.status` and `after.status`, and the id of the status
// field in `data.statusFieldId`. The trigger matches on the two values only; the
// field id is there for the run record, not for matching.

export const WORKFLOW_ITEM_KINDS = [
  "task",
  "entry",
  "record",
  "submission",
  "process",
  "event",
  "page",
  "project",
  "member",
  "webhook",
  "none",
] as const;

export type WorkflowItemKind = (typeof WORKFLOW_ITEM_KINDS)[number];

export type WorkflowEvent = {
  /** A uuid made at the source. Schedule: "sched:<ruleId>:<occurrenceISO>"; timed: "timed:<kind>:<ruleId>:<taskId>:<dueDateISO>". */
  eventId: string;
  type: TriggerType;
  workspaceId: string;
  /** For project scope. */
  projectId?: string | null;
  /** The person who made the change; null for schedule and timed events. */
  actorId: string | null;
  item: { kind: WorkflowItemKind; id: string | null };
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  changed?: string[];
  /** Trigger-specific values. */
  data: Record<string, unknown>;
};

/** A value as text: strings as they are, numbers and booleans as text, anything else null. */
export function textAt(source: Record<string, unknown> | undefined, key: string): string | null {
  const value = source?.[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/** The string items of a list-valued key; anything else, and non-string items, are left out. */
export function listAt(source: Record<string, unknown> | undefined, key: string): string[] {
  const value = source?.[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item: unknown): item is string => typeof item === "string");
}

/** Whether a field key is in the event's `changed` list. */
export function isChanged(event: WorkflowEvent, key: string): boolean {
  return event.changed?.includes(key) === true;
}

/** The project a task belongs to: the `after` state, or the event's project scope. */
export function taskProjectId(event: WorkflowEvent): string | null {
  return textAt(event.after, "projectId") ?? event.projectId ?? null;
}
