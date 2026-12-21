import { getActionModule, registerActionModule, type ActionModule } from "./registry.js";
import { taskSetStatus } from "./task-set-status.js";
import { taskSetAssignee } from "./task-set-assignee.js";
import { taskSetPriority } from "./task-set-priority.js";
import { taskSetDueDate } from "./task-set-due-date.js";
import { taskMoveSection } from "./task-move-section.js";
import { taskMoveProject } from "./task-move-project.js";
import { taskCreate } from "./task-create.js";
import { taskCreateSubtask } from "./task-create-subtask.js";
import { notificationSend } from "./notification-send.js";
import { emailSend } from "./email-send.js";
import { webhookDeliver } from "./webhook-deliver.js";
import { workflowRun } from "./workflow-run.js";
import { formProcessStart } from "./form-process-start.js";
import { projectCreateFromTemplate } from "./project-from-template.js";
import { calendarCreateEvent } from "./calendar-create-event.js";
import { pageCreate } from "./page-create.js";
import { spaceEntrySetField } from "./space-entry-set-field.js";
import { taskAddComment } from "./task-add-comment.js";
import { taskAddChecklistItem } from "./task-add-checklist-item.js";
import { taskAddTag, taskRemoveTag } from "./task-tags.js";
import { taskSetCustomField } from "./task-set-custom-field.js";
import { taskAssignRoundRobin } from "./task-assign-round-robin.js";
import { recordCreate } from "./record-create.js";
import { recordUpdate } from "./record-update.js";
import { httpRequest } from "./http-request.js";
import { taskAddWatcher } from "./task-add-watcher.js";

// Registers every action module the runner can call (spec 080, T039, T040). The worker imports this
// file once for its side effect. A module already registered is left as it is, so a second import
// does nothing.

export const ACTION_MODULES: readonly ActionModule[] = [
  taskSetStatus,
  taskSetAssignee,
  taskSetPriority,
  taskSetDueDate,
  taskMoveSection,
  taskMoveProject,
  taskCreate,
  taskCreateSubtask,
  notificationSend,
  emailSend,
  webhookDeliver,
  workflowRun,
  formProcessStart,
  projectCreateFromTemplate,
  calendarCreateEvent,
  pageCreate,
  spaceEntrySetField,
  taskAddComment,
  taskAddChecklistItem,
  taskAddTag,
  taskRemoveTag,
  taskSetCustomField,
  taskAssignRoundRobin,
  recordCreate,
  recordUpdate,
  httpRequest,
  taskAddWatcher,
];

for (const module of ACTION_MODULES) {
  if (getActionModule(module.type) === undefined) registerActionModule(module);
}
