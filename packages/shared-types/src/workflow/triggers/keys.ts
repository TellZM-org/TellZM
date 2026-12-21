// The trigger type keys (spec 080, contracts/catalogue.md "Triggers").
//
// They live in their own module so that `WorkflowEvent` (events.ts) can name
// `TriggerType` without importing the trigger definitions, which import
// `WorkflowEvent` in turn. `triggers/index.ts` maps every key to its definition
// through a record type, so a key with no definition, or a definition with no
// key, fails to compile.

export const TRIGGER_TYPES = [
  // Task triggers.
  "task.created",
  "task.status_changed",
  "task.completed",
  "task.assigned",
  "task.priority_changed",
  "task.due_date_changed",
  "task.entered_section",
  "task.moved",
  "task.deleted",
  "subtask.added",
  "tag.added",
  "comment.added",
  "task.field_changed",
  "checklist.all_completed",
  "task.due_soon",
  "task.overdue",
  // Other triggers.
  "schedule",
  "webhook.received",
  "form.submitted",
  "form.submission_status_changed",
  "form_process.instance_completed",
  "form_process.node_entered",
  "form_process.node_completed",
  "space_entry.created",
  "space_entry.updated",
  "space_entry.status_changed",
  "record.field_changed",
  "calendar.event_created",
  "page.published",
  "page.updated",
  "project.created",
  "member.joined",
] as const;

export type TriggerType = (typeof TRIGGER_TYPES)[number];
