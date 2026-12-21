import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { type DescribeNames, IdSchema, PrioritySchema, StatusSchema, nameOf, priorityLabel, statusLabel } from "../triggers/common.js";
import {
  AssigneeTargetSchema,
  DateTextSchema,
  FieldValueSchema,
  LongTemplateSchema,
  TemplateTextSchema,
  UserIdsSchema,
  assigneeWords,
  shortText,
  templateWords,
  valueWords,
} from "./common.js";

// Task actions (contracts/catalogue.md "Task actions"). Item: the trigger's task, or
// one created earlier in the run. Each runs through the task service with the owner's
// authority (R6); `describe` only words the config.

export const taskSetStatus = defineAction({
  type: "task.set_status",
  label: "Set status",
  category: "task",
  configSchema: z.object({ status: StatusSchema }),
  configFields: [configField("status", "Status", "status", true)],
  outsideEffect: false,
  describe: (config) => `Set status to ${statusLabel(config.status)}`,
});

export const taskSetAssignee = defineAction({
  type: "task.set_assignee",
  label: "Assign",
  category: "task",
  configSchema: z.object({ to: AssigneeTargetSchema }),
  configFields: [configField("to", "Assign to", "member", true)],
  outsideEffect: false,
  describe: (config) =>
    config.to.kind === "unassigned" ? "Remove the assignee" : `Assign the task to ${assigneeWords(config.to)}`,
});

export const taskAssignRoundRobin = defineAction({
  type: "task.assign_round_robin",
  label: "Assign in turn",
  category: "task",
  configSchema: z.object({ userIds: UserIdsSchema }),
  configFields: [configField("userIds", "Members, in turn", "members", true)],
  outsideEffect: false,
  describe: (config) => `Assign the task to each of ${config.userIds.length} members in turn`,
});

export const taskSetPriority = defineAction({
  type: "task.set_priority",
  label: "Set priority",
  category: "task",
  configSchema: z.object({ priority: PrioritySchema }),
  configFields: [configField("priority", "Priority", "choice", true)],
  outsideEffect: false,
  describe: (config) => `Set priority to ${priorityLabel(config.priority)}`,
});

export const taskSetDueDate = defineAction({
  type: "task.set_due_date",
  label: "Set due date",
  category: "task",
  configSchema: z.object({ date: DateTextSchema }),
  configFields: [configField("date", "Due date", "dateExpression", true)],
  outsideEffect: false,
  describe: (config) => `Set the due date to ${config.date}`,
});

export const taskMoveSection = defineAction({
  type: "task.move_section",
  label: "Move to section",
  category: "task",
  configSchema: z.object({ projectId: IdSchema, sectionId: IdSchema }),
  configFields: [
    configField("projectId", "Project", "project", true),
    configField("sectionId", "Section", "section", true, "projectId"),
  ],
  outsideEffect: false,
  describe: (config, names?: DescribeNames) => `Move the task to ${nameOf(names?.section, config.sectionId, "a section")}`,
});

export const taskMoveProject = defineAction({
  type: "task.move_project",
  label: "Move to project",
  category: "task",
  configSchema: z.object({ projectId: IdSchema, sectionId: IdSchema.optional() }),
  configFields: [
    configField("projectId", "Project", "project", true),
    configField("sectionId", "Section", "section", false, "projectId"),
  ],
  outsideEffect: false,
  describe: (config, names?: DescribeNames) => {
    const project = nameOf(names?.project, config.projectId, "a project");
    return config.sectionId === undefined
      ? `Move the task to ${project}`
      : `Move the task to ${nameOf(names?.section, config.sectionId, "a section")} in ${project}`;
  },
});

export const taskCreate = defineAction({
  type: "task.create",
  label: "Create task",
  category: "task",
  configSchema: z.object({
    projectId: IdSchema,
    sectionId: IdSchema.optional(),
    title: TemplateTextSchema,
    description: LongTemplateSchema.optional(),
    assignee: AssigneeTargetSchema.optional(),
    priority: PrioritySchema.optional(),
    dueDate: DateTextSchema.optional(),
  }),
  configFields: [
    configField("projectId", "Project", "project", true),
    configField("sectionId", "Section", "section", false, "projectId"),
    configField("title", "Title", "templateText", true),
    configField("description", "Description", "longTemplateText", false),
    configField("assignee", "Assignee", "member", false),
    configField("priority", "Priority", "choice", false),
    configField("dueDate", "Due date", "dateExpression", false),
  ],
  outsideEffect: true,
  describe: (config) => `Create a task titled “${shortText(templateWords(config.title))}”`,
});

export const taskCreateSubtask = defineAction({
  type: "task.create_subtask",
  label: "Create subtask",
  category: "task",
  configSchema: z.object({
    title: TemplateTextSchema,
    assignee: AssigneeTargetSchema.optional(),
    dueDate: DateTextSchema.optional(),
  }),
  configFields: [
    configField("title", "Title", "templateText", true),
    configField("assignee", "Assignee", "member", false),
    configField("dueDate", "Due date", "dateExpression", false),
  ],
  outsideEffect: true,
  describe: (config) => `Create a subtask titled “${shortText(templateWords(config.title))}”`,
});

export const taskAddComment = defineAction({
  type: "task.add_comment",
  label: "Add comment",
  category: "task",
  configSchema: z.object({ text: LongTemplateSchema }),
  configFields: [configField("text", "Comment", "longTemplateText", true)],
  outsideEffect: true,
  describe: (config) => `Add a comment: “${shortText(templateWords(config.text))}”`,
});

export const taskAddTag = defineAction({
  type: "task.add_tag",
  label: "Add tag",
  category: "task",
  configSchema: z.object({ tagId: IdSchema }),
  configFields: [configField("tagId", "Tag", "tag", true)],
  outsideEffect: false,
  describe: () => "Add a chosen tag to the task",
});

export const taskRemoveTag = defineAction({
  type: "task.remove_tag",
  label: "Remove tag",
  category: "task",
  configSchema: z.object({ tagId: IdSchema }),
  configFields: [configField("tagId", "Tag", "tag", true)],
  outsideEffect: false,
  describe: () => "Remove a chosen tag from the task",
});

export const taskSetCustomField = defineAction({
  type: "task.set_custom_field",
  label: "Set custom field",
  category: "task",
  configSchema: z.object({ fieldId: IdSchema, value: FieldValueSchema }),
  configFields: [
    configField("fieldId", "Custom field", "customField", true),
    configField("value", "Value", "templateText", true),
  ],
  outsideEffect: false,
  describe: (config) => `Set a custom field to ${shortText(templateWords(valueWords(config.value)))}`,
});

export const taskAddChecklistItem = defineAction({
  type: "task.add_checklist_item",
  label: "Add checklist item",
  category: "task",
  configSchema: z.object({ text: TemplateTextSchema, mandatory: z.boolean().optional() }),
  configFields: [
    configField("text", "Item", "templateText", true),
    configField("mandatory", "Mandatory", "boolean", false),
  ],
  outsideEffect: false,
  describe: (config) =>
    config.mandatory === true
      ? `Add a mandatory checklist item “${config.text}”`
      : `Add a checklist item “${config.text}”`,
});
