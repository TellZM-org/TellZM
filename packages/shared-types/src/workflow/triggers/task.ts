import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { listAt, taskProjectId, textAt } from "../events.js";
import {
  type DescribeNames,
  IdSchema,
  NoConfigSchema,
  PrioritySchema,
  StatusSchema,
  nameOf,
  priorityLabel,
  statusLabel,
  taskSurface,
} from "./common.js";

// Task triggers (contracts/catalogue.md "Task triggers"). Item: the task.
//
// Filters absent from the config match everything, with two exceptions noted at
// their trigger: task.completed and task.assigned check the state the event must
// reach, whatever the config says. Values read from `event.data`: `tagId`
// (tag.added), `fieldId` (task.field_changed), `mentionedUserIds` (comment.added),
// `days` (task.due_soon). Change triggers read `event.before` and `event.after`.
//
// What the publisher must send (contracts/events.md):
// - status changes (task.status_changed, task.completed): `before.status` and
//   `after.status` for every status change, so the trigger can check the transition.
// - assignments (task.assigned): `after.assigneeId` as the new assignee's id, and
//   the event only when it is a person (not on unassignment).
// - task.due_soon: `data.days`, always, as the day count the scan used.
// - moves (task.moved, task.entered_section): `after.projectId` and `after.sectionId`
//   for the target. `event.projectId` is the fallback for the project.

/**
 * The statuses that count as complete (spec 080, decision on "completed"): the same
 * test as the outbound `task.completed` event, so the two agree on what done means.
 */
/** The statuses that mean a task is complete, matched without regard to case. */
export const COMPLETED_STATUSES = ["done", "completed"] as const;

const COMPLETED_STATUS = new RegExp(`^(${COMPLETED_STATUSES.join("|")})$`, "i");

/** Whether a status value is a completed one. */
function isCompletedStatus(status: string | null): boolean {
  return status !== null && COMPLETED_STATUS.test(status);
}

/**
 * Whether a task status means the task is complete (spec 080). The due-date scan and the task
 * triggers share this test, so they agree on what done means.
 */
export function isCompleteStatus(status: string): boolean {
  return COMPLETED_STATUS.test(status);
}

export const taskCreated = defineTrigger({
  type: "task.created",
  label: "Task created",
  category: "task",
  itemKind: "task",
  configSchema: z.object({
    projectId: IdSchema.optional(),
    sectionId: IdSchema.optional(),
    includeSubtasks: z.boolean().default(false),
  }),
  configFields: [
    configField("projectId", "Project", "project", false),
    configField("sectionId", "Section", "section", false, "projectId"),
    configField("includeSubtasks", "Include subtasks", "boolean", false),
  ],
  ...taskSurface(false),
  matches: (config, event) => {
    if (event.after?.isSubtask === true && !config.includeSubtasks) return false;
    if (config.projectId !== undefined && taskProjectId(event) !== config.projectId) return false;
    if (config.sectionId !== undefined && textAt(event.after, "sectionId") !== config.sectionId) return false;
    return true;
  },
  describe: (config, names?: DescribeNames) => {
    const project = config.projectId === undefined ? "" : ` in ${nameOf(names?.project, config.projectId, "a project")}`;
    const section = config.sectionId === undefined ? "" : `, in ${nameOf(names?.section, config.sectionId, "a section")}`;
    const subtasks = config.includeSubtasks ? " (subtasks included)" : "";
    return `When a task is created${project}${section}${subtasks}`;
  },
  firesFrom: ["createTask (every caller)"],
});

export const taskStatusChanged = defineTrigger({
  type: "task.status_changed",
  label: "Status changed",
  category: "task",
  itemKind: "task",
  configSchema: z.object({
    fromStatus: StatusSchema.optional(),
    toStatus: StatusSchema.optional(),
  }),
  configFields: [
    // The statuses are those of the rule's project scope, so no `dependsOn` here.
    configField("fromStatus", "From status", "status", false),
    configField("toStatus", "To status", "status", false),
  ],
  ...taskSurface(true),
  matches: (config, event) =>
    (config.fromStatus === undefined || textAt(event.before, "status") === config.fromStatus) &&
    (config.toStatus === undefined || textAt(event.after, "status") === config.toStatus),
  describe: (config) => {
    const from = config.fromStatus === undefined ? "" : ` from ${statusLabel(config.fromStatus)}`;
    const to = config.toStatus === undefined ? "" : ` to ${statusLabel(config.toStatus)}`;
    return `When a task's status changes${from}${to}`;
  },
  firesFrom: ["updateTask", "bulkAction"],
});

export const taskCompleted = defineTrigger({
  type: "task.completed",
  label: "Task completed",
  category: "task",
  itemKind: "task",
  configSchema: NoConfigSchema,
  configFields: [],
  ...taskSurface(true),
  // The status must now be completed (done or completed, any case). It must have CHANGED
  // into that state: if `before` is present, it must not already have been completed.
  matches: (_config, event) =>
    isCompletedStatus(textAt(event.after, "status")) &&
    (event.before === undefined || !isCompletedStatus(textAt(event.before, "status"))),
  describe: () => "When a task is completed",
  firesFrom: ["updateTask (status becomes done or completed)"],
});

export const taskAssigned = defineTrigger({
  type: "task.assigned",
  label: "Task assigned",
  category: "task",
  itemKind: "task",
  configSchema: z.object({
    // A member's id, or "anyone" (the same as leaving it out).
    toUserId: IdSchema.optional(),
  }),
  configFields: [configField("toUserId", "Assigned to", "member", false)],
  ...taskSurface(true),
  // An unassigned task (a null or empty assignee) never matches. When `before` is
  // present, the assignee must have changed: a save that leaves it alone is not an assignment.
  matches: (config, event) => {
    const assignee = textAt(event.after, "assigneeId");
    if (assignee === null || assignee === "") return false;
    if (event.before !== undefined && textAt(event.before, "assigneeId") === assignee) return false;
    return config.toUserId === undefined || config.toUserId === "anyone" || assignee === config.toUserId;
  },
  describe: (config, names?: DescribeNames) =>
    config.toUserId === undefined || config.toUserId === "anyone"
      ? "When a task is assigned to anyone"
      : `When a task is assigned to ${nameOf(names?.member, config.toUserId, "a chosen member")}`,
  firesFrom: ["createTask with an assignee", "updateTask (assignee changes to non-null)"],
});

export const taskPriorityChanged = defineTrigger({
  type: "task.priority_changed",
  label: "Priority changed",
  category: "task",
  itemKind: "task",
  configSchema: z.object({ toPriority: PrioritySchema.optional() }),
  configFields: [configField("toPriority", "To priority", "choice", false)],
  ...taskSurface(true),
  matches: (config, event) =>
    config.toPriority === undefined || textAt(event.after, "priority") === config.toPriority,
  describe: (config) =>
    config.toPriority === undefined
      ? "When a task's priority changes"
      : `When a task's priority changes to ${priorityLabel(config.toPriority)}`,
  firesFrom: ["updateTask"],
});

export const taskDueDateChanged = defineTrigger({
  type: "task.due_date_changed",
  label: "Due date changed",
  category: "task",
  itemKind: "task",
  configSchema: NoConfigSchema,
  configFields: [],
  ...taskSurface(true),
  matches: () => true,
  describe: () => "When a task's due date changes",
  firesFrom: ["updateTask"],
});

export const taskEnteredSection = defineTrigger({
  type: "task.entered_section",
  label: "Task entered a section",
  category: "task",
  itemKind: "task",
  configSchema: z.object({
    projectId: IdSchema,
    sectionId: IdSchema,
  }),
  configFields: [
    configField("projectId", "Project", "project", true),
    configField("sectionId", "Section", "section", true, "projectId"),
  ],
  ...taskSurface(true),
  matches: (config, event) =>
    taskProjectId(event) === config.projectId && textAt(event.after, "sectionId") === config.sectionId,
  describe: (config, names?: DescribeNames) =>
    `When a task enters ${nameOf(names?.section, config.sectionId, "a section")}`,
  firesFrom: ["createTask", "updateTask", "moveTask", "reorderProjectTasks", "bulk move"],
});

export const taskMoved = defineTrigger({
  type: "task.moved",
  label: "Task moved",
  category: "task",
  itemKind: "task",
  configSchema: z.object({
    toProjectId: IdSchema.optional(),
    toSectionId: IdSchema.optional(),
  }),
  configFields: [
    configField("toProjectId", "To project", "project", false),
    configField("toSectionId", "To section", "section", false, "toProjectId"),
  ],
  ...taskSurface(true),
  // When `before` is present, the project or the section must differ from it: a save
  // that leaves the task where it was is not a move. The target project comes from
  // `after` first, then the event (taskProjectId).
  matches: (config, event) => {
    if (event.before !== undefined) {
      const fromProject = textAt(event.before, "projectId") ?? event.projectId ?? null;
      const projectChanged = fromProject !== taskProjectId(event);
      const sectionChanged = textAt(event.before, "sectionId") !== textAt(event.after, "sectionId");
      if (!projectChanged && !sectionChanged) return false;
    }
    return (
      (config.toProjectId === undefined || taskProjectId(event) === config.toProjectId) &&
      (config.toSectionId === undefined || textAt(event.after, "sectionId") === config.toSectionId)
    );
  },
  describe: (config, names?: DescribeNames) => {
    const project = config.toProjectId === undefined ? "" : ` to ${nameOf(names?.project, config.toProjectId, "a project")}`;
    const section = config.toSectionId === undefined ? "" : ` into ${nameOf(names?.section, config.toSectionId, "a section")}`;
    return `When a task is moved${project}${section}`;
  },
  firesFrom: ["moveTask", "bulk move"],
});

export const taskDeleted = defineTrigger({
  type: "task.deleted",
  label: "Task deleted",
  category: "task",
  itemKind: "task",
  configSchema: NoConfigSchema,
  configFields: [],
  ...taskSurface(false),
  matches: () => true,
  describe: () => "When a task is deleted",
  // A cascade (a deleted parent) publishes once, for the top item only.
  firesFrom: ["deleteTask", "bulk delete (top item only for cascades)"],
});

export const subtaskAdded = defineTrigger({
  type: "subtask.added",
  label: "Subtask added",
  category: "task",
  itemKind: "task",
  configSchema: NoConfigSchema,
  configFields: [],
  ...taskSurface(false),
  matches: () => true,
  describe: () => "When a subtask is added to a task",
  firesFrom: ["createTask with a parent"],
});

export const tagAdded = defineTrigger({
  type: "tag.added",
  label: "Tag added",
  category: "task",
  itemKind: "task",
  configSchema: z.object({ tagId: IdSchema.optional() }),
  configFields: [configField("tagId", "Tag", "tag", false)],
  ...taskSurface(false),
  matches: (config, event) => config.tagId === undefined || textAt(event.data, "tagId") === config.tagId,
  describe: (config) =>
    config.tagId === undefined ? "When a tag is added to a task" : "When a chosen tag is added to a task",
  firesFrom: ["tagService.addTagToTask"],
});

export const commentAdded = defineTrigger({
  type: "comment.added",
  label: "Comment added",
  category: "task",
  itemKind: "task",
  configSchema: z.object({ mentionsUserId: IdSchema.optional() }),
  configFields: [configField("mentionsUserId", "Mentions", "member", false)],
  ...taskSurface(false),
  matches: (config, event) =>
    config.mentionsUserId === undefined || listAt(event.data, "mentionedUserIds").includes(config.mentionsUserId),
  describe: (config) =>
    config.mentionsUserId === undefined
      ? "When someone comments on a task"
      : "When someone mentions a chosen person in a task comment",
  firesFrom: ["commentService.createComment"],
});

export const taskFieldChanged = defineTrigger({
  type: "task.field_changed",
  label: "Custom field changed",
  category: "task",
  itemKind: "task",
  configSchema: z.object({ fieldId: IdSchema }),
  configFields: [configField("fieldId", "Custom field", "customField", true)],
  ...taskSurface(true),
  matches: (config, event) => textAt(event.data, "fieldId") === config.fieldId,
  describe: () => "When a task's custom field changes",
  firesFrom: ["customFieldService.setValue"],
});

export const checklistAllCompleted = defineTrigger({
  type: "checklist.all_completed",
  label: "Checklist completed",
  category: "task",
  itemKind: "task",
  configSchema: NoConfigSchema,
  configFields: [],
  ...taskSurface(false),
  matches: () => true,
  describe: () => "When every item on a task's checklist is done",
  firesFrom: ["checklistService.updateItem", "assistant checklist toggle"],
});

export const taskDueSoon = defineTrigger({
  type: "task.due_soon",
  label: "Due soon",
  category: "task",
  itemKind: "task",
  configSchema: z.object({ days: z.number().int().min(1).max(30) }),
  configFields: [configField("days", "Days before the due date", "number", true)],
  ...taskSurface(false),
  // The publisher names the count each scan used. A missing count, or another count, is not this rule's event.
  matches: (config, event) => {
    const days = event.data["days"];
    return typeof days === "number" && days === config.days;
  },
  describe: (config) => `When a task is due within ${config.days} ${config.days === 1 ? "day" : "days"}`,
  firesFrom: ["schedule tick (every 5 minutes)"],
});

export const taskOverdue = defineTrigger({
  type: "task.overdue",
  label: "Overdue",
  category: "task",
  itemKind: "task",
  configSchema: NoConfigSchema,
  configFields: [],
  ...taskSurface(false),
  matches: () => true,
  describe: () => "When a task becomes overdue",
  firesFrom: ["schedule tick (every 5 minutes)"],
});
