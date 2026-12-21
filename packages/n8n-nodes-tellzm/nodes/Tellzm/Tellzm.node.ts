// Main Axon action node. Resource × Operation dropdown that dispatches into
// per-module handlers. Each module's INodeProperties[] lives in
// descriptions/<module>.ts; aggregated through descriptions/_index.ts.
//
// Operation handler dispatch table: { [resource]: { [operation]: handler } }.
// Handlers receive (this, itemIndex) and return one or more output items.

import type {
  IExecuteFunctions,
  ILoadOptionsFunctions,
  INodeExecutionData,
  INodePropertyOptions,
  INodeType,
  INodeTypeDescription,
} from "n8n-workflow";

import { apiRequest } from "./helpers/apiRequest.js";
import { axonNodeProperties } from "./descriptions/_index.js";
import * as tasks from "./descriptions/tasks.js";
import * as projects from "./descriptions/projects.js";
import * as forms from "./descriptions/forms.js";
import * as formProcess from "./descriptions/form-process.js";
import * as pages from "./descriptions/pages.js";
import * as dataTables from "./descriptions/data-tables.js";
import * as calendar from "./descriptions/calendar.js";
import * as routines from "./descriptions/routines.js";
import * as raw from "./descriptions/raw.js";

type Handler = (this: IExecuteFunctions, itemIndex: number) => Promise<INodeExecutionData[]>;
type Dispatch = Record<string, Record<string, Handler>>;

const DISPATCH: Dispatch = {
  task: tasks.handlers,
  project: projects.handlers,
  form: forms.handlers,
  formProcess: formProcess.handlers,
  page: pages.handlers,
  dataTable: dataTables.handlers,
  calendar: calendar.handlers,
  routine: routines.handlers,
  raw: raw.handlers,
};

export class Tellzm implements INodeType {
  description: INodeTypeDescription = {
    displayName: "TellZM",
    name: "tellzm",
    icon: "file:axon.svg",
    group: ["transform"],
    version: 1,
    subtitle: '={{$parameter.operation + ": " + $parameter.resource}}',
    description: "Read, create, update, and act on TellZM entities.",
    defaults: { name: "Tellzm" },
    inputs: ["main"],
    outputs: ["main"],
    credentials: [{ name: "tellzmOAuth2Api", required: true }],
    properties: axonNodeProperties,
  };

  // Populates the Workspace dropdown from /mcp/whoami, so the UI always
  // mirrors the credential's effective allow-list (mode + ids).
  methods = {
    loadOptions: {
      async loadWorkspaces(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
        const res = (await apiRequest.call(this, "GET", "/mcp/whoami")) as {
          data?: {
            workspaces?: Array<{ id: string; name: string; slug: string; isPersonal?: boolean }>;
          };
        };
        const list = res?.data?.workspaces ?? [];
        if (list.length === 0) {
          return [
            {
              name: "(no workspaces — re-authorize the credential)",
              value: "",
            },
          ];
        }
        return list.map((w) => ({
          name: w.isPersonal ? `${w.name} (Personal)` : w.name,
          value: w.slug,
          description: `Workspace slug: ${w.slug}`,
        }));
      },
    },
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const returnData: INodeExecutionData[] = [];

    for (let i = 0; i < items.length; i++) {
      const resource = this.getNodeParameter("resource", i) as string;
      const operation = this.getNodeParameter("operation", i) as string;
      const resourceHandlers = DISPATCH[resource];
      if (!resourceHandlers) {
        throw new Error(`Unknown resource: ${resource}`);
      }
      const handler = resourceHandlers[operation];
      if (!handler) {
        throw new Error(`Unknown operation "${operation}" for resource "${resource}"`);
      }
      const out = await handler.call(this, i);
      returnData.push(...out);
    }
    return [returnData];
  }
}
