import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";
import { deriveIdempotencyKey } from "../helpers/idempotency.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["project"], ...(ops ? { operation: ops } : {}) },
});

export const properties: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: show(),
    default: "list",
    options: [
      { name: "Get", value: "get", action: "Get a project" },
      { name: "List", value: "list", action: "List projects" },
      { name: "Create", value: "create", action: "Create a project" },
      { name: "Update", value: "update", action: "Update a project" },
      { name: "Delete", value: "delete", action: "Delete a project" },
    ],
  },
  {
    displayName: "Project ID",
    name: "projectId",
    type: "string",
    required: true,
    default: "",
    description: "The id (or slug) of the project",
    displayOptions: show(["get", "update", "delete"]),
  },
  {
    displayName: "Project Body (JSON)",
    name: "projectBody",
    type: "json",
    default: '{\n  "name": "",\n  "color": null,\n  "description": null\n}',
    required: true,
    description: "Project fields: name (required for create), color, description, ownerId, status, dueDate.",
    displayOptions: show(["create", "update"]),
  },
];

// Note: all calls go through MCP JSON-RPC `tools/call`. The /mcp endpoint
// honors the OAuth Bearer token; the Tellzm REST routes do not.

async function get(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "projects.read");
  const projectId = this.getNodeParameter("projectId", i) as string;
  const data = await mcpCall.call(this, "get_project", { projectId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function list(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "projects.read");
  const data = await mcpCall.call(this, "list_projects", {});
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((p) => ({
    json: p as unknown as Record<string, never>,
  }));
}

async function create(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "projects.write");
  const body = this.getNodeParameter("projectBody", i) as Record<string, unknown>;
  const key = deriveIdempotencyKey(this, i, "project.create");
  const data = await mcpCall.call(this, "create_project", body, { idempotencyKey: key });
  return [{ json: data as unknown as Record<string, never> }];
}

async function update(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "projects.write");
  const projectId = this.getNodeParameter("projectId", i) as string;
  const body = this.getNodeParameter("projectBody", i) as Record<string, unknown>;
  const data = await mcpCall.call(this, "update_project", { projectId, ...body });
  return [{ json: data as unknown as Record<string, never> }];
}

async function del(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "projects.write");
  const projectId = this.getNodeParameter("projectId", i) as string;
  await mcpCall.call(this, "delete_project", { projectId });
  return [{ json: { ok: true, projectId, deleted: true } }];
}

export const handlers = { get, list, create, update, "delete": del };
