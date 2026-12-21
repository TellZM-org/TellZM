import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { textAt } from "../events.js";
import { IdSchema, surface } from "./common.js";

// Calendar trigger (contracts/catalogue.md "Other triggers"). Item: event.
//
// The sub-calendar is in `event.data.subCalendarId`. Values are under `event.*`.

export const calendarEventCreated = defineTrigger({
  type: "calendar.event_created",
  label: "Calendar event created",
  category: "calendar",
  itemKind: "event",
  configSchema: z.object({ subCalendarId: IdSchema.optional() }),
  configFields: [configField("subCalendarId", "Calendar", "subCalendar", false)],
  ...surface([{ path: "event.*", label: "Event value", kind: "text" }]),
  matches: (config, event) =>
    config.subCalendarId === undefined || textAt(event.data, "subCalendarId") === config.subCalendarId,
  describe: (config) =>
    config.subCalendarId === undefined
      ? "When a calendar event is created"
      : "When an event is created in a chosen calendar",
  firesFrom: ["createEvent", "the create-event workflow action"],
});
