import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";
import { deriveIdempotencyKey } from "../helpers/idempotency.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["form"], ...(ops ? { operation: ops } : {}) },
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
      { name: "Get", value: "get", action: "Get a form" },
      { name: "List", value: "list", action: "List forms" },
      { name: "List Submissions", value: "listSubmissions", action: "List form submissions" },
      { name: "Submit", value: "submit", action: "Server-side submit a form" },
      { name: "Delete Submission", value: "deleteSubmission", action: "Delete a submission" },
    ],
  },
  {
    displayName: "Form ID",
    name: "formId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the form",
    displayOptions: show(["get", "listSubmissions", "submit"]),
  },
  {
    displayName: "Submission ID",
    name: "submissionId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the submission",
    displayOptions: show(["deleteSubmission"]),
  },
  {
    displayName: "Submission Values (JSON)",
    name: "submissionValues",
    type: "json",
    default: "{}",
    required: true,
    description: "Object mapping form field keys to values, e.g. { name: 'Alice', amount: 42 }",
    displayOptions: show(["submit"]),
  },
];

async function get(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.read");
  const formId = this.getNodeParameter("formId", i) as string;
  const data = await mcpCall.call(this, "forms_get", { formId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function list(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.read");
  const data = await mcpCall.call(this, "forms_list", {});
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((f) => ({
    json: f as unknown as Record<string, never>,
  }));
}

async function listSubmissions(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.read");
  const formId = this.getNodeParameter("formId", i) as string;
  const data = await mcpCall.call(this, "submissions_list", { formId });
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((s) => ({
    json: s as unknown as Record<string, never>,
  }));
}

async function submit(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.write");
  const formId = this.getNodeParameter("formId", i) as string;
  const values = this.getNodeParameter("submissionValues", i) as Record<string, unknown>;
  const key = deriveIdempotencyKey(this, i, "form.submit");
  const data = await mcpCall.call(this, "submissions_submit", { formId, values }, { idempotencyKey: key });
  return [{ json: data as unknown as Record<string, never> }];
}

async function deleteSubmission(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.write");
  const submissionId = this.getNodeParameter("submissionId", i) as string;
  await mcpCall.call(this, "submissions_delete", { submissionId });
  return [{ json: { ok: true, submissionId, deleted: true } }];
}

export const handlers = { get, list, listSubmissions, submit, deleteSubmission };
