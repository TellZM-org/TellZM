import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { isChanged, textAt } from "../events.js";
import { IdSchema, surface } from "./common.js";

// Table record trigger (contracts/catalogue.md "Other triggers"). Item: record.
//
// The table is in `event.data.tableId`. The changed field is named by the rule and
// tested against `event.changed`. Values are under `record.values.*`, `before.*`
// and `after.*`.

export const recordFieldChanged = defineTrigger({
  type: "record.field_changed",
  label: "Table record field changed",
  category: "table",
  itemKind: "record",
  configSchema: z.object({
    tableId: IdSchema,
    fieldId: IdSchema,
  }),
  configFields: [
    configField("tableId", "Table", "table", true),
    configField("fieldId", "Field", "tableField", true, "tableId"),
  ],
  ...surface([
    { path: "record.values.*", label: "Field value", kind: "text" },
    { path: "before.*", label: "Before: field value", kind: "text" },
    { path: "after.*", label: "After: field value", kind: "text" },
    { path: "changed", label: "Changed fields", kind: "changed" },
  ]),
  matches: (config, event) => textAt(event.data, "tableId") === config.tableId && isChanged(event, config.fieldId),
  describe: () => "When a chosen field of a table record changes",
  firesFrom: ["base-record.service (createRecord, patchRecord, delete and restore)"],
});
