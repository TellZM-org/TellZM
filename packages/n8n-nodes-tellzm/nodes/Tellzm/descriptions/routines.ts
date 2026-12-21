import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["routine"], ...(ops ? { operation: ops } : {}) },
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
      { name: "Get", value: "get", action: "Get a routine" },
      { name: "List", value: "list", action: "List routines" },
      { name: "List Runs", value: "listRuns", action: "List runs" },
      { name: "Submit Task Value", value: "submitTaskValue", action: "Submit a routine task value" },
      { name: "Update Routine Task", value: "updateRoutineTask", action: "Update a routine task" },
    ],
  },
  {
    displayName: "Routine ID",
    name: "routineId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the routine",
    displayOptions: show(["get", "listRuns", "submitTaskValue", "updateRoutineTask"]),
  },
  {
    displayName: "Run ID",
    name: "runId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the routine run",
    displayOptions: show(["submitTaskValue"]),
  },
  {
    displayName: "Task ID",
    name: "routineTaskId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the routine task",
    displayOptions: show(["submitTaskValue", "updateRoutineTask"]),
  },
  {
    displayName: "Task Value (JSON)",
    name: "taskValue",
    type: "json",
    default: "{}",
    required: true,
    description: "The value submitted for the routine task",
    displayOptions: show(["submitTaskValue"]),
  },
  {
    displayName: "Routine Task Body (JSON)",
    name: "routineTaskBody",
    type: "json",
    default: "{}",
    required: true,
    description: "Routine task fields to update",
    displayOptions: show(["updateRoutineTask"]),
  },
];

async function get(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "routines.read");
  const routineId = this.getNodeParameter("routineId", i) as string;
  const data = await mcpCall.call(this, "get_routine", { routineId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function list(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "routines.read");
  const data = await mcpCall.call(this, "list_routines", {});
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((r) => ({
    json: r as unknown as Record<string, never>,
  }));
}

async function listRuns(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "routines.read");
  const routineId = this.getNodeParameter("routineId", i) as string;
  const data = await mcpCall.call(this, "list_routine_runs", { routineId });
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((r) => ({
    json: r as unknown as Record<string, never>,
  }));
}

async function submitTaskValue(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "datapoints.write");
  const routineTaskId = this.getNodeParameter("routineTaskId", i) as string;
  const value = this.getNodeParameter("value", i) as unknown;
  const data = await mcpCall.call(this, "submit_routine_task_value", { routineTaskId, value });
  return [{ json: data as unknown as Record<string, never> }];
}

async function updateRoutineTask(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "routines.write");
  const routineTaskId = this.getNodeParameter("routineTaskId", i) as string;
  const body = this.getNodeParameter("routineTaskBody", i) as Record<string, unknown>;
  const data = await mcpCall.call(this, "update_routine_task", { routineTaskId, ...body });
  return [{ json: data as unknown as Record<string, never> }];
}

export const handlers = { get, list, listRuns, submitTaskValue, updateRoutineTask };
