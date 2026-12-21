import type { TriggerDefinition } from "../define.js";
import { TRIGGER_TYPES, type TriggerType } from "./keys.js";
import { calendarEventCreated } from "./calendar.js";
import { memberJoined } from "./member.js";
import { pagePublished, pageUpdated } from "./page.js";
import { projectCreated } from "./project.js";
import { recordFieldChanged } from "./record.js";
import { spaceEntryCreated, spaceEntryStatusChanged, spaceEntryUpdated } from "./space.js";
import { processInstanceCompleted, processNodeCompleted, processNodeEntered } from "./process.js";
import { formSubmissionStatusChanged, formSubmitted } from "./form.js";
import { scheduleTrigger } from "./schedule.js";
import { webhookReceived } from "./webhook.js";
import {
  checklistAllCompleted,
  commentAdded,
  subtaskAdded,
  tagAdded,
  taskAssigned,
  taskCompleted,
  taskCreated,
  taskDeleted,
  taskDueDateChanged,
  taskDueSoon,
  taskEnteredSection,
  taskFieldChanged,
  taskMoved,
  taskOverdue,
  taskPriorityChanged,
  taskStatusChanged,
} from "./task.js";

// The trigger registry (spec 080, contracts/catalogue.md "Triggers").
//
// `TRIGGERS` is typed as a record over every key of TRIGGER_TYPES. A key without
// a definition, or a definition under a key that is not in the catalogue, is a
// compile error here. The catalogue contract test also compares the keys with
// the tables of contracts/catalogue.md.

export { TRIGGER_TYPES };
export type { TriggerType };
export { COMPLETED_STATUSES, isCompleteStatus } from "./task.js";

export const TRIGGERS: Readonly<Record<TriggerType, TriggerDefinition>> = {
  "task.created": taskCreated,
  "task.status_changed": taskStatusChanged,
  "task.completed": taskCompleted,
  "task.assigned": taskAssigned,
  "task.priority_changed": taskPriorityChanged,
  "task.due_date_changed": taskDueDateChanged,
  "task.entered_section": taskEnteredSection,
  "task.moved": taskMoved,
  "task.deleted": taskDeleted,
  "subtask.added": subtaskAdded,
  "tag.added": tagAdded,
  "comment.added": commentAdded,
  "task.field_changed": taskFieldChanged,
  "checklist.all_completed": checklistAllCompleted,
  "task.due_soon": taskDueSoon,
  "task.overdue": taskOverdue,
  schedule: scheduleTrigger,
  "webhook.received": webhookReceived,
  "form.submitted": formSubmitted,
  "form.submission_status_changed": formSubmissionStatusChanged,
  "form_process.instance_completed": processInstanceCompleted,
  "form_process.node_entered": processNodeEntered,
  "form_process.node_completed": processNodeCompleted,
  "space_entry.created": spaceEntryCreated,
  "space_entry.updated": spaceEntryUpdated,
  "space_entry.status_changed": spaceEntryStatusChanged,
  "record.field_changed": recordFieldChanged,
  "calendar.event_created": calendarEventCreated,
  "page.published": pagePublished,
  "page.updated": pageUpdated,
  "project.created": projectCreated,
  "member.joined": memberJoined,
};
