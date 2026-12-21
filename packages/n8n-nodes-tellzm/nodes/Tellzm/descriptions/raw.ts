// Raw escape-hatch — call any MCP tool by name with a JSON args object.
// Lets power users invoke tools the wrapper modules don't surface yet.

import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["raw"], ...(ops ? { operation: ops } : {}) },
});

export const properties: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: show(),
    default: "call",
    options: [{ name: "Call Tool", value: "call", action: "Call any MCP tool by name" }],
  },
  {
    displayName: "Tool Name",
    name: "tool",
    type: "string",
    required: true,
    default: "list_projects",
    description:
      "MCP tool name (snake_case). See https://tellzm.com/docs/mcp for the full catalog or hit /mcp/catalog for a JSON list.",
    displayOptions: show(["call"]),
  },
  {
    displayName: "Arguments (JSON)",
    name: "args",
    type: "json",
    default: "{}",
    description:
      "Object of arguments to pass to the tool. e.g. { \"taskId\": \"abc\" } or { \"workspaceSlug\": \"acme\" }",
    displayOptions: show(["call"]),
  },
];

async function call(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  const tool = this.getNodeParameter("tool", i) as string;
  const args = this.getNodeParameter("args", i, {}) as Record<string, unknown>;
  const data = await mcpCall.call(this, tool, args);
  return [{ json: data as unknown as Record<string, never> }];
}

export const handlers = { call };
