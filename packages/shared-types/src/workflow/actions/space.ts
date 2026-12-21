import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";
import { FieldValueSchema, shortText, valueWords } from "./common.js";

// Space actions (contracts/catalogue.md "Other actions"). The entry is the trigger's
// space entry; the value is typed by the field the person picks.

export const spaceEntrySetField = defineAction({
  type: "space_entry.set_field",
  label: "Set entry field",
  category: "space",
  configSchema: z.object({ fieldId: IdSchema, value: FieldValueSchema }),
  configFields: [
    configField("fieldId", "Field", "spaceField", true),
    // A text value may hold placeholders, like a custom field's value.
    configField("value", "Value", "templateText", true),
  ],
  outsideEffect: false,
  describe: (config) => `Set a space field to ${shortText(valueWords(config.value))}`,
});
