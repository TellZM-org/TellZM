import { z } from "zod";
import type { FieldValue } from "@axon/shared-types";
import type { PrismaClient } from "@prisma/client";
import { checkSpaceAccess } from "../../../services/space/space-role.service.js";
import { publishWorkflowEvents, type ChainStop, type WorkflowEvent } from "../../../services/workflow/events.js";
import { reportError } from "../../instrument.js";
import { isActiveWorkspaceMember } from "../../workspace-guard.js";
import { IdSchema } from "./config-schemas.js";
import { parseDueDate } from "./task-set-due-date.js";
import type { ActionSource, Authority, OwnerContext, RefusalKind } from "./registry.js";

// Shared by the table record modules (spec 080, T118, R6, R17). The owner's right to write a table is the one the
// record routes apply (requireRecordAccess, minRole MEMBER): an active member of the table's workspace who is not
// a guest. A table that belongs to a space also needs the owner to be a contributor of that space, the same check
// space_entry.set_field makes (a space has its own roles).

const NOT_MEMBER = "The workflow's owner is not a member of this workspace";
export const CANNOT_WRITE_TABLE = "The workflow's owner cannot write to this table";
/** A contributor of a space changes what is theirs; which entry it is stands fixed only when the step runs (spec 088). */
export const OWN_ENTRIES_ONLY = "The workflow's owner may change only their own and assigned entries of this space";
export const TABLE_ELSEWHERE = "That table is not in this workspace or was deleted";
export const FIELD_ELSEWHERE = "That field is not a field of this table";
export const RECORD_ELSEWHERE = "That record is not a record of this table, or was deleted";

const UNSETTABLE = new Set(["formula", "attachment", "checklist"]);

/** A value as a config carries it: text may hold placeholders, the field decides the type when the step runs. */
const ValueSchema = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(200)).max(50),
]);

/** Values keyed by field id: between 1 and 100 fields, as the catalogue states. */
export const ValuesSchema = z.record(IdSchema, ValueSchema).refine((values) => {
  const count = Object.keys(values).length;
  return count >= 1 && count <= 100;
}, "Give between 1 and 100 field values");

function refuse(reason: string, kind: RefusalKind): Authority {
  return { allowed: false, reason, requirement: "write to the table", kind };
}

/**
 * Whether the owner may write to a table. `approved` is set when an admin approved the step (T088): the space
 * contributor check is then skipped, and the workspace boundary is kept.
 */
export async function tableWriteAccess(
  prisma: PrismaClient,
  owner: Pick<OwnerContext, "ownerId" | "workspaceId">,
  tableId: string,
  approved: boolean,
): Promise<Authority> {
  const table = await prisma.baseTable.findFirst({
    where: { id: tableId, deletedAt: null },
    select: { workspaceId: true },
  });
  if (table === null || table.workspaceId !== owner.workspaceId) return refuse(TABLE_ELSEWHERE, "boundary");
  if (!(await isActiveWorkspaceMember(prisma, owner.workspaceId, owner.ownerId))) return refuse(NOT_MEMBER, "boundary");

  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: owner.workspaceId, userId: owner.ownerId } },
    select: { role: true },
  });
  if (member === null || member.role === "GUEST") return refuse(CANNOT_WRITE_TABLE, "capability");

  const space = await prisma.space.findFirst({ where: { tableId, deletedAt: null }, select: { id: true } });
  if (space !== null && !approved && !(await checkSpaceAccess(prisma, space.id, owner.ownerId, "contributor"))) {
    return refuse(CANNOT_WRITE_TABLE, "capability");
  }
  return { allowed: true };
}

type ValueIn = z.infer<typeof ValueSchema>;
type Shaped = { ok: true; value: FieldValue } | { ok: false; reason: string };

/**
 * One value as its field's type stores it. Text, long text, URL and the like pass through. A user field takes
 * {userId}, a date is an ISO date or a date expression read in the workspace's time zone, a number and a checkbox
 * are read from their text. A value that does not read as its type fails the step, with the reason.
 */
function shapeOne(type: string, value: ValueIn, timeZone: string): Shaped {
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
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, reason: `${raw} is not a number` };
    }
    case "checkbox":
      if (raw === "true" || raw === "false") return { ok: true, value: raw === "true" };
      return { ok: false, reason: `${raw} is not yes or no` };
    default:
      return { ok: true, value };
  }
}

export type ShapedValues = { ok: true; value: Record<string, FieldValue> } | { ok: false; reason: string };

/**
 * The values keyed by field id, shaped for each field of the table. A field of another table, or one a workflow
 * cannot set (a formula, an attachment, a checklist), fails the step before anything is written.
 */
export async function shapeRecordValues(
  prisma: PrismaClient,
  tableId: string,
  values: Record<string, ValueIn>,
  timeZone: string,
): Promise<ShapedValues> {
  const fields = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
    select: { id: true, type: true },
  });
  const typeOf = new Map(fields.map((field) => [field.id, field.type]));
  const out: Record<string, FieldValue> = {};
  for (const [fieldId, value] of Object.entries(values)) {
    const type = typeOf.get(fieldId);
    if (type === undefined) return { ok: false, reason: FIELD_ELSEWHERE };
    if (UNSETTABLE.has(type)) return { ok: false, reason: `A ${type} field cannot be set by a workflow` };
    const shaped = shapeOne(type, value, timeZone);
    if (!shaped.ok) return shaped;
    out[fieldId] = shaped.value;
  }
  return { ok: true, value: out };
}

/**
 * Publishes the events a record write collected, with the run's origin, awaited, so the chain result reaches the
 * step. A failure is reported and does not fail the step: the write is already committed.
 */
export async function publishCollected(
  prisma: PrismaClient,
  events: WorkflowEvent[],
  origin: ActionSource["origin"],
  action: string,
): Promise<ChainStop[] | undefined> {
  if (events.length === 0) return undefined;
  try {
    const result = await publishWorkflowEvents(prisma, events, origin);
    return result.chainStopped;
  } catch (err) {
    reportError(err, { tags: { area: "workflow-action", action } });
    return undefined;
  }
}
