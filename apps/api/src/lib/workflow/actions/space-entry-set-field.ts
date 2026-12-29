import { z } from "zod";
import type { FieldValue, workflowV2 } from "@axon/shared-types";
import { patchRecord } from "../../../services/base/base-record.service.js";
import { spaceWriteRefusal } from "../../../services/space/space-permissions.service.js";
import { checkSpaceAccess } from "../../../services/space/space-role.service.js";
import { publishWorkflowEvents, type WorkflowEvent } from "../../../services/workflow/events.js";
import { reportError } from "../../instrument.js";
import { isActiveWorkspaceMember } from "../../workspace-guard.js";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { OWN_ENTRIES_ONLY } from "./record-common.js";
import { dryRunOutcome, failed } from "./task-common.js";
import { parseDueDate } from "./task-set-due-date.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// space_entry.set_field (catalogue "Other actions"): sets one field of the space entry that started the run,
// as the owner. The entry is the trigger's item (an `entry` event); a run started by anything else fails.
//
// The write goes through patchRecord with the owner as the actor and the run's origin, so the change publishes
// with that origin and can chain. The events are collected and published here, awaited, so the run has the
// chain result. Loops are cut by the origin chain, so the write does not suppress its own events.
//
// Authority: a space has its own roles (viewer, contributor, manager), not the workspace capabilities, so the
// owner's right is checked when the step runs, on the entry's space, with checkSpaceAccess at contributor.
//
// The value is shaped for the field's type here, where the type is known: a user field takes {userId}, a
// date may be a relative expression resolved when the run runs, an empty text clears the field.

const ValueSchema = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(200)).max(50),
]);

const Config = z.object({ fieldId: IdSchema, value: ValueSchema });

const NOT_MEMBER = "The workflow's owner is not a member of this workspace";
const NO_ENTRY = "This step acts on a space entry, and the trigger has none";
const NOT_IN_WORKSPACE = "The entry is not in this workspace or was deleted";
const NOT_IN_SPACE = "That entry is not in a space";
const CANNOT_CHANGE = "The workflow's owner cannot change this entry";
const NOT_THIS_TABLE = "That field is not a field of this entry's table";
const TRIGGER_SPACE_GONE = "The space this trigger watches is not in this workspace";

/** The triggers whose items are space entries: each names the space it watches. */
const SPACE_TRIGGERS: readonly string[] = ["space_entry.created", "space_entry.updated", "space_entry.status_changed"];

/**
 * The space a trigger watches, or null for a trigger that names none. Such a trigger's items are not space
 * entries of a known space, so the authority cannot check one; the run checks the entry's space.
 */
function spaceOfTrigger(trigger: workflowV2.RuleTrigger | undefined): string | null {
  if (trigger === undefined || !SPACE_TRIGGERS.includes(trigger.type)) return null;
  const spaceId: unknown = trigger.config["spaceId"];
  return typeof spaceId === "string" ? spaceId : null;
}

/** The shaped value, or the reason it cannot be stored (a date that does not read). */
type Shaped = { ok: true; value: FieldValue } | { ok: false; reason: string };

/**
 * The value as the field's type stores it. Only text needs shaping; the other kinds pass through. A date
 * is an absolute ISO date (kept as written) or a date expression read in the workspace's time zone (M3), the
 * same parser the task due-date steps use. An expression that does not read fails the step.
 */
function shapedValue(type: string, value: z.infer<typeof ValueSchema>, timeZone: string): Shaped {
  if (typeof value !== "string") return { ok: true, value };
  const raw = value.trim();
  if (raw === "") return { ok: true, value: null };
  switch (type) {
    case "user":
      return { ok: true, value: { userId: raw } };
    case "date":
    case "datetime": {
      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return { ok: true, value: raw };
      const day = parseDueDate(raw, new Date(), timeZone);
      return day === null ? { ok: false, reason: `${raw} is not a date` } : { ok: true, value: day.toISOString() };
    }
    case "number": {
      const n = Number(raw);
      return { ok: true, value: Number.isFinite(n) ? n : raw };
    }
    case "checkbox":
      return { ok: true, value: raw === "true" };
    default:
      return { ok: true, value };
  }
}

/** Publishes the collected events with the run's origin, awaited. A failure is reported, not thrown. */
async function publishCollected(
  prisma: ActionRunContext["prisma"],
  events: WorkflowEvent[],
  origin: ActionRunContext["source"]["origin"],
): Promise<void> {
  if (events.length === 0) return;
  try {
    await publishWorkflowEvents(prisma, events, origin);
  } catch (err) {
    reportError(err, { tags: { area: "workflow-action", action: "space_entry.set_field" } });
  }
}

async function setField(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const item = ctx.event.item;
  if (item.kind !== "entry" || item.id === null) return failed(NO_ENTRY);

  const entry = await ctx.prisma.baseRecord.findFirst({
    where: { id: item.id, deletedAt: null, table: { workspaceId: ctx.workspaceId } },
    select: { id: true, tableId: true },
  });
  if (entry === null) return failed(NOT_IN_WORKSPACE);

  const space = await ctx.prisma.space.findFirst({
    where: { tableId: entry.tableId, deletedAt: null },
    select: { id: true },
  });
  if (space === null) return failed(NOT_IN_SPACE);
  // Checked at run time: the owner's role in the space may have changed since the trigger. Not under approved
  // authority (T088): an admin approved this step. The entry's workspace and space lookups above are kept.
  if (ctx.approvedAuthority === undefined) {
    if (!(await checkSpaceAccess(ctx.prisma, space.id, ctx.ownerId, "contributor"))) return failed(CANNOT_CHANGE);
    if ((await spaceWriteRefusal(ctx.prisma, entry.tableId, ctx.ownerId, { kind: "edit", entryIds: [entry.id] })) !== null) {
      return failed(OWN_ENTRIES_ONLY, { entryId: entry.id });
    }
  }

  const field = await ctx.prisma.baseField.findFirst({
    where: { id: config.fieldId, tableId: entry.tableId, deletedAt: null },
    select: { type: true },
  });
  if (field === null) return failed(NOT_THIS_TABLE, { fieldId: config.fieldId });

  const shaped = shapedValue(field.type, config.value, ctx.context.timeZone);
  if (!shaped.ok) return failed(shaped.reason);
  const value = shaped.value;
  if (dry) return dryRunOutcome({ entryId: entry.id, fieldId: config.fieldId, value });

  const collected: WorkflowEvent[] = [];
  const result = await patchRecord(
    ctx.prisma,
    entry.id,
    { [config.fieldId]: value },
    { actorId: ctx.ownerId, origin: ctx.source.origin, collect: collected },
  );
  if ("error" in result) return failed(result.message, { code: result.error, entryId: entry.id });
  await publishCollected(ctx.prisma, collected, ctx.source.origin);
  return { status: "succeeded", details: { entryId: entry.id, fieldId: config.fieldId, value } };
}

export const spaceEntrySetField: ActionModule = {
  type: "space_entry.set_field",
  // The contributor right on the trigger's space, the same check the run makes on the entry's space (T088, R6).
  authority: async (owner: OwnerContext, config): Promise<Authority> => {
    if (!(await isActiveWorkspaceMember(owner.prisma, owner.workspaceId, owner.ownerId))) {
      return { allowed: false, reason: NOT_MEMBER, requirement: "space contributor", kind: "boundary" };
    }
    if (readConfig(Config, config) === null) {
      return { allowed: false, reason: SETTINGS_INVALID, requirement: "space contributor", kind: "boundary" };
    }
    const spaceId = spaceOfTrigger(owner.trigger);
    if (spaceId === null) return { allowed: true };
    const space = await owner.prisma.space.findFirst({
      where: { id: spaceId, workspaceId: owner.workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (space === null) return { allowed: false, reason: TRIGGER_SPACE_GONE, requirement: "space contributor", kind: "boundary" };
    if (!(await checkSpaceAccess(owner.prisma, space.id, owner.ownerId, "contributor"))) {
      return { allowed: false, reason: CANNOT_CHANGE, requirement: "space contributor", kind: "capability" };
    }
    return { allowed: true };
  },
  plan: (ctx) => setField(ctx, true),
  run: (ctx) => setField(ctx, false),
};
