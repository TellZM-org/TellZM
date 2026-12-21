// The action type keys (spec 080, contracts/catalogue.md "Actions" and "Task watchers").
//
// The flow steps `branch` and `wait` are step kinds (steps.ts), not actions, so they
// are not listed here. `integration.push` was removed (no implementation).
// `actions/index.ts` maps every key to its definition through a record type, so a
// key with no definition, or a definition with no key, fails to compile.

export const ACTION_TYPES = [
  // Task actions.
  "task.set_status",
  "task.set_assignee",
  "task.assign_round_robin",
  "task.set_priority",
  "task.set_due_date",
  "task.move_section",
  "task.move_project",
  "task.create",
  "task.create_subtask",
  "task.add_comment",
  "task.add_tag",
  "task.remove_tag",
  "task.set_custom_field",
  "task.add_checklist_item",
  // Other actions.
  "notification.send",
  "email.send",
  "webhook.deliver",
  "http.request",
  "workflow.run",
  "project.create_from_template",
  "form_process.start",
  "calendar.create_event",
  "page.create",
  "space_entry.set_field",
  "record.create",
  "record.update",
  // Task watchers.
  "task.add_watcher",
] as const;

export type ActionType = (typeof ACTION_TYPES)[number];
