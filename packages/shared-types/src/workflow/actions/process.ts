import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";

// Form processes (contracts/catalogue.md "Other actions"). Starting a process goes
// through the engine's start function (R17), with the owner's trigger authority.

export const formProcessStart = defineAction({
  type: "form_process.start",
  label: "Start form process",
  category: "process",
  configSchema: z.object({
    templateId: IdSchema,
    // Starting values, keyed by field id. Text may hold placeholders.
    values: z.record(IdSchema, z.string().max(10_000)).optional(),
  }),
  configFields: [
    configField("templateId", "Process template", "processTemplate", true),
    // Starting values may hold placeholders.
    { ...configField("values", "Starting values", "keyValue", false), templated: true },
  ],
  outsideEffect: true,
  describe: () => "Start a form process from a chosen template",
});
