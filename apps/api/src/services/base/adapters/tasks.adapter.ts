import { Priority, type Prisma, type PrismaClient } from "@prisma/client";
import type { BaseField, FilterLeaf, ProjectedRecord } from "@axon/shared-types";
import { canOpen, getProjectAccess, taskWhere } from "../../project-access/index.js";
import { choiceCondition, dateCondition, pageArgs, pageOf, textCondition } from "./conditions.js";
import type { SystemTableAdapter, SystemListOpts, SystemGetOpts } from "./types.js";

const TASK_FIELDS: BaseField[] = [
  mkField("title", "Title", "text"),
  mkField("status", "Status", "select", {
    type: "select",
    options: [
      { id: "todo", label: "To do", color: "#888884" },
      { id: "in_progress", label: "In progress", color: "#60A5FA" },
      { id: "done", label: "Done", color: "#34D399" },
      { id: "blocked", label: "Blocked", color: "#F87171" },
      { id: "archived", label: "Archived", color: "#2E2E2E" },
    ],
  }),
  mkField("priority", "Priority", "select", {
    type: "select",
    options: [
      { id: "URGENT", label: "Urgent", color: "#F87171" },
      { id: "HIGH", label: "High", color: "#FB923C" },
      { id: "MEDIUM", label: "Medium", color: "#FBBF24" },
      { id: "LOW", label: "Low", color: "#60A5FA" },
      { id: "NONE", label: "None", color: "#888884" },
    ],
  }),
  mkField("dueDate", "Due date", "date"),
  mkField("startDate", "Start date", "date"),
  mkField("completedAt", "Completed at", "datetime"),
  mkField("assigneeId", "Assignee", "text"),
  mkField("projectId", "Project", "text"),
  mkField("sectionId", "Section", "text"),
  mkField("parentTaskId", "Parent task", "text"),
  mkField("createdAt", "Created", "datetime"),
  mkField("updatedAt", "Updated", "datetime"),
];

function mkField(
  id: string,
  name: string,
  type: BaseField["type"],
  config?: BaseField["config"],
): BaseField {
  return {
    id,
    tableId: "system:tasks",
    name,
    type,
    config: config ?? ({ type } as BaseField["config"]),
    position: 0,
    isPrimary: id === "title",
    deletedAt: null,
  };
}

const COLUMNS = {
  id: true,
  title: true,
  status: true,
  priority: true,
  dueDate: true,
  startDate: true,
  completedAt: true,
  assigneeId: true,
  projectId: true,
  sectionId: true,
  parentTaskId: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.TaskSelect;

function toProjected(task: Prisma.TaskGetPayload<{ select: typeof COLUMNS }>): ProjectedRecord {
  const { id, createdAt, updatedAt, dueDate, startDate, completedAt, ...plain } = task;
  return {
    id,
    sourceRef: { kind: "system", id: "tasks" },
    values: {
      ...plain,
      dueDate: dueDate?.toISOString() ?? null,
      startDate: startDate?.toISOString() ?? null,
      completedAt: completedAt?.toISOString() ?? null,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    },
    isReadOnly: true,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

const NONE: Prisma.TaskWhereInput = { id: { in: [] } };

function condition(leaf: FilterLeaf): Prisma.TaskWhereInput {
  const empty = leaf.op === "is_empty";
  switch (leaf.fieldId) {
    case "title":
      return empty ? NONE : { title: textCondition(leaf) };
    case "status":
      return empty ? NONE : { status: textCondition(leaf) };
    case "priority":
      return empty ? NONE : { priority: choiceCondition(leaf, Priority) };
    case "projectId":
      return empty ? NONE : { projectId: textCondition(leaf) };
    case "assigneeId":
      return { assigneeId: empty ? null : textCondition(leaf) };
    case "sectionId":
      return { sectionId: empty ? null : textCondition(leaf) };
    case "parentTaskId":
      return { parentTaskId: empty ? null : textCondition(leaf) };
    case "dueDate":
      return { dueDate: empty ? null : dateCondition(leaf) };
    case "startDate":
      return { startDate: empty ? null : dateCondition(leaf) };
    case "completedAt":
      return { completedAt: empty ? null : dateCondition(leaf) };
    case "createdAt":
      return empty ? NONE : { createdAt: dateCondition(leaf) };
    case "updatedAt":
      return empty ? NONE : { updatedAt: dateCondition(leaf) };
    default:
      return NONE;
  }
}

export const tasksAdapter: SystemTableAdapter = {
  key: "tasks",
  getFields: () => TASK_FIELDS,

  async list(prisma: PrismaClient, opts: SystemListOpts) {
    const access = await getProjectAccess(prisma, opts.userId, opts.workspaceId);
    const conditions = (opts.filter?.children ?? []).map(condition);
    const rows = await prisma.task.findMany({
      where: taskWhere(access, { assigned: true }, { parentTaskId: null, deletedAt: null }, ...conditions),
      select: COLUMNS,
      orderBy: [{ dueDate: "asc" }, { sortOrder: "asc" }, { id: "asc" }],
      ...pageArgs(opts),
    });
    return pageOf(rows.map(toProjected), opts);
  },

  async get(prisma: PrismaClient, opts: SystemGetOpts) {
    const access = await getProjectAccess(prisma, opts.userId, opts.workspaceId);
    const task = await prisma.task.findFirst({
      where: taskWhere(access, { assigned: true }, { id: opts.recordId, deletedAt: null }),
      select: COLUMNS,
    });
    if (task === null) return null;
    // The task above an assigned one can be closed.
    const above = canOpen(access, { projectId: task.projectId, taskId: task.parentTaskId });
    return toProjected(above ? task : { ...task, parentTaskId: null });
  },
};
