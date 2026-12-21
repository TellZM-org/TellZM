import type { PrismaClient } from "@prisma/client";
import type {
  BaseField,
  FieldValue,
  ProjectedRecord,
} from "@axon/shared-types";
import * as taskService from "../../task.service.js";
import { evaluateLeafInMemory } from "../in-memory-filter.js";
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

function toProjected(task: Record<string, unknown>): ProjectedRecord {
  const values: Record<string, FieldValue> = {
    title: (task["title"] as string) ?? null,
    status: (task["status"] as string) ?? null,
    priority: (task["priority"] as string) ?? null,
    dueDate: task["dueDate"] ? new Date(task["dueDate"] as string).toISOString() : null,
    startDate: task["startDate"] ? new Date(task["startDate"] as string).toISOString() : null,
    completedAt: task["completedAt"]
      ? new Date(task["completedAt"] as string).toISOString()
      : null,
    assigneeId: (task["assigneeId"] as string) ?? null,
    projectId: (task["projectId"] as string) ?? null,
    sectionId: (task["sectionId"] as string) ?? null,
    parentTaskId: (task["parentTaskId"] as string) ?? null,
    createdAt: task["createdAt"] ? new Date(task["createdAt"] as string).toISOString() : null,
    updatedAt: task["updatedAt"] ? new Date(task["updatedAt"] as string).toISOString() : null,
  };
  return {
    id: task["id"] as string,
    sourceRef: { kind: "system", id: "tasks" },
    values,
    isReadOnly: true,
    createdAt: task["createdAt"]
      ? new Date(task["createdAt"] as string).toISOString()
      : new Date().toISOString(),
    updatedAt: task["updatedAt"]
      ? new Date(task["updatedAt"] as string).toISOString()
      : new Date().toISOString(),
  };
}

export const tasksAdapter: SystemTableAdapter = {
  key: "tasks",
  getFields: () => TASK_FIELDS,

  async list(prisma: PrismaClient, opts: SystemListOpts) {
    // Push down what the underlying service can handle
    const filters: {
      status?: string;
      assigneeId?: string;
      priority?: string;
      projectId?: string;
      search?: string;
      limit?: number;
    } = { limit: Math.min((opts.limit ?? 100) * 2, 500) };

    const residual: typeof opts.filter = opts.filter
      ? { op: "and", children: [] }
      : undefined;

    if (opts.filter) {
      for (const leaf of opts.filter.children) {
        if (leaf.fieldId === "status" && leaf.op === "is" && typeof leaf.value === "string") {
          filters.status = leaf.value;
        } else if (
          leaf.fieldId === "priority" &&
          leaf.op === "is" &&
          typeof leaf.value === "string"
        ) {
          filters.priority = leaf.value;
        } else if (
          leaf.fieldId === "assigneeId" &&
          leaf.op === "equals" &&
          typeof leaf.value === "string"
        ) {
          filters.assigneeId = leaf.value;
        } else if (
          leaf.fieldId === "projectId" &&
          leaf.op === "equals" &&
          typeof leaf.value === "string"
        ) {
          filters.projectId = leaf.value;
        } else if (
          leaf.fieldId === "title" &&
          leaf.op === "contains" &&
          typeof leaf.value === "string"
        ) {
          filters.search = leaf.value;
        } else {
          residual?.children.push(leaf);
        }
      }
    }

    const result = await taskService.listWorkspaceTasks(
      prisma,
      opts.workspaceId,
      opts.userId,
      filters,
    );
    const tasks = (result as { data: Array<Record<string, unknown>> }).data ?? [];

    let projected = tasks.map(toProjected);

    if (residual && residual.children.length > 0) {
      projected = projected.filter((record) =>
        residual.children.every((leaf) => evaluateLeafInMemory(leaf, record)),
      );
    }

    // Cursor-based continuation on id for stable paging
    let start = 0;
    if (opts.cursor) {
      const idx = projected.findIndex((r) => r.id === opts.cursor);
      start = idx >= 0 ? idx + 1 : 0;
    }
    const page = projected.slice(start, start + opts.limit);
    const nextCursor =
      start + opts.limit < projected.length ? page[page.length - 1]!.id : null;

    return { items: page, nextCursor };
  },

  async get(prisma: PrismaClient, opts: SystemGetOpts) {
    const task = await taskService.getTask(prisma, opts.recordId, opts.userId);
    if (!task || (task as { workspaceId?: string }).workspaceId !== opts.workspaceId) return null;
    return toProjected(task as unknown as Record<string, unknown>);
  },
};
