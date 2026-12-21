import type { ActionDefinition } from "../define.js";
import { ACTION_TYPES, type ActionType } from "./keys.js";
import { notificationSend, emailSend } from "./notify.js";
import { webhookDeliver } from "./webhook.js";
import { httpRequest } from "./http.js";
import { workflowRun } from "./workflow.js";
import { projectCreateFromTemplate } from "./project.js";
import { formProcessStart } from "./process.js";
import { calendarCreateEvent } from "./calendar.js";
import { pageCreate } from "./page.js";
import { spaceEntrySetField } from "./space.js";
import { recordCreate, recordUpdate } from "./record.js";
import { taskAddWatcher } from "./watcher.js";
import {
  taskAddChecklistItem,
  taskAddComment,
  taskAddTag,
  taskAssignRoundRobin,
  taskCreate,
  taskCreateSubtask,
  taskMoveProject,
  taskMoveSection,
  taskRemoveTag,
  taskSetAssignee,
  taskSetCustomField,
  taskSetDueDate,
  taskSetPriority,
  taskSetStatus,
} from "./task.js";

// The action registry (spec 080, contracts/catalogue.md "Actions" and "Task watchers").
//
// `ACTIONS` is typed as a record over every key of ACTION_TYPES. A key without a
// definition, or a definition under a key that is not in the catalogue, is a compile
// error here. The catalogue contract test also compares the keys with the tables of
// contracts/catalogue.md. The flow steps `branch` and `wait` are not actions.

export { ACTION_TYPES };
export type { ActionType };

export const ACTIONS: Readonly<Record<ActionType, ActionDefinition>> = {
  "task.set_status": taskSetStatus,
  "task.set_assignee": taskSetAssignee,
  "task.assign_round_robin": taskAssignRoundRobin,
  "task.set_priority": taskSetPriority,
  "task.set_due_date": taskSetDueDate,
  "task.move_section": taskMoveSection,
  "task.move_project": taskMoveProject,
  "task.create": taskCreate,
  "task.create_subtask": taskCreateSubtask,
  "task.add_comment": taskAddComment,
  "task.add_tag": taskAddTag,
  "task.remove_tag": taskRemoveTag,
  "task.set_custom_field": taskSetCustomField,
  "task.add_checklist_item": taskAddChecklistItem,
  "notification.send": notificationSend,
  "email.send": emailSend,
  "webhook.deliver": webhookDeliver,
  "http.request": httpRequest,
  "workflow.run": workflowRun,
  "project.create_from_template": projectCreateFromTemplate,
  "form_process.start": formProcessStart,
  "calendar.create_event": calendarCreateEvent,
  "page.create": pageCreate,
  "space_entry.set_field": spaceEntrySetField,
  "record.create": recordCreate,
  "record.update": recordUpdate,
  "task.add_watcher": taskAddWatcher,
};
