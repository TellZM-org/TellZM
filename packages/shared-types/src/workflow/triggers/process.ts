import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { textAt } from "../events.js";
import { IdSchema, surface } from "./common.js";

// Form process triggers (contracts/catalogue.md "Other triggers"). Item: process.
//
// The process template is `event.data.templateId`; the step (for the node
// triggers) is `event.data.nodeId`. Values are under `process.*` and `node.*`.

const processSurface = surface([{ path: "process.*", label: "Process value", kind: "text" }]);
const nodeSurface = surface([
  { path: "process.*", label: "Process value", kind: "text" },
  { path: "node.*", label: "Step value", kind: "text" },
]);

export const processInstanceCompleted = defineTrigger({
  type: "form_process.instance_completed",
  label: "Process completed",
  category: "process",
  itemKind: "process",
  configSchema: z.object({ templateId: IdSchema.optional() }),
  configFields: [configField("templateId", "Process", "processTemplate", false)],
  ...processSurface,
  matches: (config, event) => config.templateId === undefined || textAt(event.data, "templateId") === config.templateId,
  describe: (config) =>
    config.templateId === undefined ? "When a form process is completed" : "When a chosen form process is completed",
  firesFrom: ["engine.service completeInstance and every completion path"],
});

export const processNodeEntered = defineTrigger({
  type: "form_process.node_entered",
  label: "Process step started",
  category: "process",
  itemKind: "process",
  configSchema: z.object({
    templateId: IdSchema,
    nodeId: IdSchema.optional(),
  }),
  configFields: [
    configField("templateId", "Process", "processTemplate", true),
    configField("nodeId", "Step", "text", false),
  ],
  ...nodeSurface,
  matches: (config, event) =>
    textAt(event.data, "templateId") === config.templateId &&
    (config.nodeId === undefined || textAt(event.data, "nodeId") === config.nodeId),
  describe: () => "When a form process reaches a chosen step",
  firesFrom: ["engine.service (node entered)"],
});

export const processNodeCompleted = defineTrigger({
  type: "form_process.node_completed",
  label: "Process step completed",
  category: "process",
  itemKind: "process",
  configSchema: z.object({
    templateId: IdSchema,
    nodeId: IdSchema.optional(),
  }),
  configFields: [
    configField("templateId", "Process", "processTemplate", true),
    configField("nodeId", "Step", "text", false),
  ],
  ...nodeSurface,
  matches: (config, event) =>
    textAt(event.data, "templateId") === config.templateId &&
    (config.nodeId === undefined || textAt(event.data, "nodeId") === config.nodeId),
  describe: () => "When a form process completes a chosen step",
  firesFrom: ["engine.service (node completed)"],
});
