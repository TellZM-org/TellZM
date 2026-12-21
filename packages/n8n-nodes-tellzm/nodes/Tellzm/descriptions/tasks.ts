import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";
import { deriveIdempotencyKey } from "../helpers/idempotency.js";

const showOn = (resource: string, ops?: string[]): INodeProperties["displayOptions"] => ({
  show: {
    resource: [resource],
    ...(ops ? { operation: ops } : {}),
  },
});

export const properties: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: showOn("task"),
    default: "list",
    options: [
      { name: "Get", value: "get", description: "Get one task by id", action: "Get a task" },
      { name: "List", value: "list", description: "List tasks with filters; paginates transparently", action: "List tasks" },
      { name: "Search", value: "search", description: "Full-text search across tasks", action: "Search tasks" },
      { name: "Create", value: "create", description: "Create a new task", action: "Create a task" },
      { name: "Update", value: "update", description: "Update an existing task", action: "Update a task" },
      { name: "Delete", value: "delete", description: "Soft-delete a task", action: "Delete a task" },
      { name: "Complete", value: "complete", description: "Mark a task as done", action: "Complete a task" },
    ],
  },
  {
    displayName: "Task ID",
    name: "taskId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the task",
    displayOptions: showOn("task", ["get", "update", "delete", "complete"]),
  },
  {
    displayName: "Project ID",
    name: "projectId",
    type: "string",
    default: "",
    description: "Filter to tasks in this project (optional)",
    displayOptions: showOn("task", ["list"]),
  },
  {
    displayName: "Status",
    name: "status",
    type: "options",
    default: "",
    description: "Filter to tasks with this status",
    options: [
      { name: "(Any)", value: "" },
      { name: "Todo", value: "todo" },
      { name: "In Progress", value: "in_progress" },
      { name: "Done", value: "done" },
      { name: "Blocked", value: "blocked" },
    ],
    displayOptions: showOn("task", ["list"]),
  },
  {
    displayName: "Assignee ID",
    name: "assigneeId",
    type: "string",
    default: "",
    description: "Filter to tasks assigned to this user (optional)",
    displayOptions: showOn("task", ["list"]),
  },
  {
    displayName: "Search Query",
    name: "q",
    type: "string",
    required: true,
    default: "",
    description: "Text to search for in task titles + descriptions",
    displayOptions: showOn("task", ["search"]),
  },
  {
    displayName: "Task Body (JSON)",
    name: "taskBody",
    type: "json",
    default: '{\n  "title": "",\n  "projectId": ""\n}',
    required: true,
    description: "Task fields. For create: title and projectId are required; description, assigneeId, dueDate, priority, status, tags[] are optional.",
    displayOptions: showOn("task", ["create", "update"]),
  },
];

// All calls go through MCP JSON-RPC (`tools/call`). The /mcp endpoint accepts
// the OAuth Bearer token; the platform's Clerk-only REST routes do not.

async function get(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "tasks.read");
  const taskId = this.getNodeParameter("taskId", i) as string;
  const data = await mcpCall.call(this, "get_task", { taskId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function list(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "tasks.read");
  const args: Record<string, unknown> = {};
  const projectId = this.getNodeParameter("projectId", i, "") as string;
  const status = this.getNodeParameter("status", i, "") as string;
  const assigneeId = this.getNodeParameter("assigneeId", i, "") as string;
  if (projectId) args.projectId = projectId;
  if (status) args.status = status;
  if (assigneeId) args.assigneeId = assigneeId;
  const data = await mcpCall.call(this, "list_tasks", args);
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((t) => ({
    json: t as unknown as Record<string, never>,
  }));
}

async function search(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "tasks.read");
  const q = this.getNodeParameter("q", i) as string;
  const data = await mcpCall.call(this, "search_tasks", { query: q });
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((t) => ({
    json: t as unknown as Record<string, never>,
  }));
}

async function create(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "tasks.write");
  const body = this.getNodeParameter("taskBody", i) as Record<string, unknown>;
  const key = deriveIdempotencyKey(this, i, "task.create");
  const data = await mcpCall.call(this, "create_task", body, { idempotencyKey: key });
  return [{ json: data as unknown as Record<string, never> }];
}

async function update(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "tasks.write");
  const taskId = this.getNodeParameter("taskId", i) as string;
  const body = this.getNodeParameter("taskBody", i) as Record<string, unknown>;
  const data = await mcpCall.call(this, "update_task", { taskId, ...body });
  return [{ json: data as unknown as Record<string, never> }];
}

async function del(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "tasks.write");
  const taskId = this.getNodeParameter("taskId", i) as string;
  await mcpCall.call(this, "delete_task", { taskId });
  return [{ json: { ok: true, taskId, deleted: true } }];
}

async function complete(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "tasks.write");
  const taskId = this.getNodeParameter("taskId", i) as string;
  // No dedicated complete_task tool — update with status=done.
  const data = await mcpCall.call(this, "update_task", { taskId, status: "done" });
  return [{ json: data as unknown as Record<string, never> }];
}

export const handlers = { get, list, search, create, update, "delete": del, complete };
