import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";
import { FieldValuesSchema, TemplateTextSchema } from "./common.js";

// Table record actions (contracts/catalogue.md "Other actions"). `values` is keyed by
// field id and typed by each field; text values may hold placeholders.

export const recordCreate = defineAction({
  type: "record.create",
  label: "Create table record",
  category: "record",
  configSchema: z.object({ tableId: IdSchema, values: FieldValuesSchema }),
  configFields: [
    configField("tableId", "Table", "table", true),
    // Text values may hold placeholders.
    { ...configField("values", "Values", "keyValue", true), templated: true },
  ],
  outsideEffect: true,
  describe: () => "Create a record in a chosen table",
});

export const recordUpdate = defineAction({
  type: "record.update",
  label: "Update table record",
  category: "record",
  configSchema: z.object({
    tableId: IdSchema,
    // A template, for example `{{record.id}}` from the trigger.
    recordId: TemplateTextSchema,
    values: FieldValuesSchema,
  }),
  configFields: [
    configField("tableId", "Table", "table", true),
    // A plain id must be a row of `tableId`. A template (for example `{{record.id}}`) is
    // accepted as written. EXECUTOR NOTE: when the value is a template, the executor must
    // resolve it and then scope the lookup by `tableId` (never by the id alone).
    { ...configField("recordId", "Record", "record", true, "tableId"), templated: true },
    { ...configField("values", "Values", "keyValue", true), templated: true },
  ],
  outsideEffect: false,
  describe: () => "Update a record in a chosen table",
});
