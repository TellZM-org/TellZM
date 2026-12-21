import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";
import { DateTextSchema, TemplateTextSchema } from "./common.js";

// Calendar actions (contracts/catalogue.md "Other actions"). The start and end are
// date text: a date placeholder or an expression such as `{{today + 1d}}`. The save
// check parses them; the schema only bounds them.

export const calendarCreateEvent = defineAction({
  type: "calendar.create_event",
  label: "Create calendar event",
  category: "calendar",
  configSchema: z.object({
    subCalendarId: IdSchema,
    title: TemplateTextSchema,
    start: DateTextSchema,
    end: DateTextSchema.optional(),
  }),
  configFields: [
    configField("subCalendarId", "Calendar", "subCalendar", true),
    configField("title", "Title", "templateText", true),
    configField("start", "Start", "dateExpression", true),
    configField("end", "End", "dateExpression", false),
  ],
  outsideEffect: true,
  describe: (config) =>
    config.end === undefined
      ? `Create a calendar event “${config.title}” starting ${config.start}`
      : `Create a calendar event “${config.title}” from ${config.start} to ${config.end}`,
});
