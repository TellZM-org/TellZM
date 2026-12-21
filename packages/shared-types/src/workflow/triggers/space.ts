import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { isChanged, textAt, type WorkflowEvent } from "../events.js";
import { IdSchema, StatusSchema, surface } from "./common.js";

// Space entry triggers (contracts/catalogue.md "Other triggers"). Item: entry.
//
// The space is in `event.data.spaceId`. Values are under `entry.values.*`; the
// change triggers also read `before.*`, `after.*`, and `changed` (the keys of
// the fields that changed).

const createdSurface = surface([{ path: "entry.values.*", label: "Field value", kind: "text" }]);

const changeSurface = surface([
  { path: "entry.values.*", label: "Field value", kind: "text" },
  { path: "before.*", label: "Before: field value", kind: "text" },
  { path: "after.*", label: "After: field value", kind: "text" },
  { path: "changed", label: "Changed fields", kind: "changed" },
]);

/** Whether the event changed at least one of the given fields (no list means any change). */
function changedAnyOf(event: WorkflowEvent, fieldIds: readonly string[] | undefined): boolean {
  if (fieldIds === undefined || fieldIds.length === 0) return true;
  return fieldIds.some((fieldId) => isChanged(event, fieldId));
}

export const spaceEntryCreated = defineTrigger({
  type: "space_entry.created",
  label: "Space entry created",
  category: "space",
  itemKind: "entry",
  configSchema: z.object({ spaceId: IdSchema }),
  configFields: [configField("spaceId", "Space", "space", true)],
  ...createdSurface,
  matches: (config, event) => textAt(event.data, "spaceId") === config.spaceId,
  describe: () => "When an entry is added to a chosen space",
  firesFrom: ["base-record.service (every path, imports included)"],
});

export const spaceEntryUpdated = defineTrigger({
  type: "space_entry.updated",
  label: "Space entry updated",
  category: "space",
  itemKind: "entry",
  configSchema: z.object({
    spaceId: IdSchema,
    fieldIds: z.array(IdSchema).max(50).optional(),
  }),
  configFields: [
    configField("spaceId", "Space", "space", true),
    // The fields must belong to the chosen space (its table), so the save checks them against spaceId.
    configField("fieldIds", "Only when these fields change", "spaceField", false, "spaceId"),
  ],
  ...changeSurface,
  matches: (config, event) =>
    textAt(event.data, "spaceId") === config.spaceId && changedAnyOf(event, config.fieldIds),
  describe: (config) =>
    config.fieldIds === undefined || config.fieldIds.length === 0
      ? "When an entry in a chosen space is updated"
      : "When a chosen field of an entry in a space changes",
  firesFrom: ["base-record.service"],
});

export const spaceEntryStatusChanged = defineTrigger({
  type: "space_entry.status_changed",
  label: "Space entry status changed",
  category: "space",
  itemKind: "entry",
  configSchema: z.object({
    spaceId: IdSchema,
    fromStatus: StatusSchema.optional(),
    toStatus: StatusSchema.optional(),
  }),
  configFields: [
    configField("spaceId", "Space", "space", true),
    configField("fromStatus", "From status", "text", false),
    configField("toStatus", "To status", "text", false),
  ],
  ...changeSurface,
  matches: (config, event) =>
    textAt(event.data, "spaceId") === config.spaceId &&
    (config.fromStatus === undefined || textAt(event.before, "status") === config.fromStatus) &&
    (config.toStatus === undefined || textAt(event.after, "status") === config.toStatus),
  describe: (config) => {
    const from = config.fromStatus === undefined ? "" : ` from ${config.fromStatus}`;
    const to = config.toStatus === undefined ? "" : ` to ${config.toStatus}`;
    return `When an entry's status in a space changes${from}${to}`;
  },
  firesFrom: ["base-record.service"],
});
