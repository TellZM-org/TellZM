import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";
import { deriveIdempotencyKey } from "../helpers/idempotency.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["formProcess"], ...(ops ? { operation: ops } : {}) },
});

export const properties: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: show(),
    default: "listTemplates",
    options: [
      // Reads
      { name: "List Templates", value: "listTemplates", action: "List templates" },
      { name: "Get Template", value: "getTemplate", action: "Get template" },
      { name: "List Instances", value: "listInstances", action: "List instances" },
      { name: "Get Instance", value: "getInstance", action: "Get instance" },
      // Native verbs
      { name: "Trigger", value: "trigger", description: "Fire a new form-process instance from a published template", action: "Trigger an instance" },
      { name: "Fire Action", value: "fireAction", description: "Advance / approve / reject / cancel a stage", action: "Fire a stage action" },
      { name: "Transition", value: "transition", description: "Admin direct status set", action: "Transition instance status" },
      { name: "Clone Template", value: "cloneTemplate", description: "Clone a template into a new draft", action: "Clone a template" },
      { name: "Archive Template", value: "archiveTemplate", description: "Mark a template as archived", action: "Archive a template" },
    ],
  },
  {
    displayName: "Template ID",
    name: "templateId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the form-process template",
    displayOptions: show(["getTemplate", "listInstances", "trigger", "cloneTemplate", "archiveTemplate"]),
  },
  {
    displayName: "Instance ID",
    name: "instanceId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the form-process instance",
    displayOptions: show(["getInstance", "fireAction", "transition"]),
  },
  {
    displayName: "Trigger Payload (JSON)",
    name: "triggerPayload",
    type: "json",
    default: "{}",
    required: true,
    description: "Field values for the form that triggers this process",
    displayOptions: show(["trigger"]),
  },
  {
    displayName: "Action",
    name: "stageAction",
    type: "options",
    required: true,
    default: "approve",
    description: "Which stage action to fire on the current node",
    options: [
      { name: "Approve / Complete", value: "approve" },
      { name: "Reject", value: "reject" },
      { name: "Cancel", value: "cancel" },
      { name: "Request", value: "request" },
      { name: "Review", value: "review" },
    ],
    displayOptions: show(["fireAction"]),
  },
  {
    displayName: "Action Note (optional)",
    name: "actionNote",
    type: "string",
    default: "",
    description: "Optional note attached to the action",
    displayOptions: show(["fireAction"]),
  },
  {
    displayName: "New Status",
    name: "newStatus",
    type: "options",
    required: true,
    default: "running",
    description: "Status to set on the instance (admin override)",
    options: [
      { name: "Running", value: "running" },
      { name: "Completed", value: "completed" },
      { name: "Rejected", value: "rejected" },
      { name: "Cancelled", value: "cancelled" },
    ],
    displayOptions: show(["transition"]),
  },
];

async function listTemplates(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.read");
  const data = await mcpCall.call(this, "list_form_process_templates", {});
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((t) => ({
    json: t as unknown as Record<string, never>,
  }));
}

async function getTemplate(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.read");
  const templateId = this.getNodeParameter("templateId", i) as string;
  const data = await mcpCall.call(this, "get_form_process_template", { templateId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function listInstances(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.read");
  const templateId = this.getNodeParameter("templateId", i, "") as string;
  const args: Record<string, unknown> = {};
  if (templateId) args.templateId = templateId;
  const data = await mcpCall.call(this, "list_form_process_instances", args);
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((p) => ({
    json: p as unknown as Record<string, never>,
  }));
}

async function getInstance(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.read");
  const instanceId = this.getNodeParameter("instanceId", i) as string;
  const data = await mcpCall.call(this, "get_form_process_instance", { instanceId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function trigger(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.write");
  const templateId = this.getNodeParameter("templateId", i) as string;
  const inputs = this.getNodeParameter("inputs", i, {}) as Record<string, unknown>;
  const key = deriveIdempotencyKey(this, i, "process.trigger");
  const data = await mcpCall.call(this, "trigger_form_process", { templateId, inputs }, { idempotencyKey: key });
  return [{ json: data as unknown as Record<string, never> }];
}

async function fireAction(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.write");
  const instance_id = this.getNodeParameter("instanceId", i) as string;
  const action_type = this.getNodeParameter("actionType", i) as string;
  const reason = this.getNodeParameter("reason", i, "") as string;
  const node_ref = this.getNodeParameter("nodeRef", i, "") as string;
  const args: Record<string, unknown> = { instance_id, action_type };
  if (reason) args.reason = reason;
  if (node_ref) args.node_ref = node_ref;
  const data = await mcpCall.call(this, "fire_form_process_action", args);
  return [{ json: data as unknown as Record<string, never> }];
}

async function transition(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.write");
  const instanceId = this.getNodeParameter("instanceId", i) as string;
  const nodeRef = this.getNodeParameter("nodeRef", i, "") as string;
  const args: Record<string, unknown> = { instanceId };
  if (nodeRef) args.nodeRef = nodeRef;
  const data = await mcpCall.call(this, "transition_form_process_instance", args);
  return [{ json: data as unknown as Record<string, never> }];
}

async function cloneTemplate(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.write");
  const templateId = this.getNodeParameter("templateId", i) as string;
  const name = this.getNodeParameter("name", i, "") as string;
  const args: Record<string, unknown> = { templateId };
  if (name) args.name = name;
  const data = await mcpCall.call(this, "clone_process_template", args);
  return [{ json: data as unknown as Record<string, never> }];
}

async function archiveTemplate(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "forms.write");
  const templateId = this.getNodeParameter("templateId", i) as string;
  await mcpCall.call(this, "archive_form_process_template", { templateId });
  return [{ json: { ok: true, templateId, archived: true } }];
}

export const handlers = {
  listTemplates,
  getTemplate,
  listInstances,
  getInstance,
  trigger,
  fireAction,
  transition,
  cloneTemplate,
  archiveTemplate,
};
