import type { BaseField, SpaceContentTypeDTO } from "@axon/shared-types";

export type EntryFieldRoles = {
  status: BaseField | null;
  assignee: BaseField | null;
  priority: BaseField | null;
};

/**
 * Which field plays which role on an entry.
 *
 * Status is resolved in order of decreasing authority:
 *   1. `statusFieldId` — the field the space designates as its board group
 *      (`space.boardGroupByFieldId`). This is user-controlled and is exactly
 *      the field the board already groups by, so the filter, the status chip
 *      and the board stay in agreement.
 *   2. a select whose name reads as a status ("Status" / "State").
 *   3. the first select, as a last resort.
 *
 * Resolving status by POSITION alone (the old behaviour) silently bound the
 * "Status" filter to whichever select came first — in the Tellzm space that is
 * Priority, so the status filter filtered priority. Position is now only the
 * fallback when neither a designation nor a recognisable name is present.
 */
export function resolveEntryFieldRoles(
  fields: BaseField[],
  contentType: SpaceContentTypeDTO | null,
  statusFieldId?: string | null,
): EntryFieldRoles {
  const declared = contentType?.fieldIds?.length ? new Set(contentType.fieldIds) : null;
  const usable = fields.filter(
    (f) => !f.deletedAt && (!declared || declared.has(f.id)),
  );
  const selects = usable.filter((f) => f.type === "select");

  // The space-designated status field (its board group-by) is authoritative and
  // is resolved against ALL non-deleted select fields — NOT the content-type
  // subset. Otherwise an entry whose content type doesn't declare that field
  // loses its status chip on the card even though it holds a value there.
  const designatedStatus = statusFieldId
    ? fields.find((f) => !f.deletedAt && f.type === "select" && f.id === statusFieldId)
    : undefined;

  const status =
    designatedStatus ??
    selects.find((f) => /\b(status|state)\b/i.test(f.name)) ??
    selects[0] ??
    null;

  // Priority is the first select that is not already the status field —
  // preferring one actually named "priority" so a status-first ordering does
  // not misassign it.
  const others = selects.filter((f) => f.id !== status?.id);
  const priority =
    others.find((f) => /priorit/i.test(f.name)) ?? others[0] ?? null;

  return {
    status,
    priority,
    assignee: usable.find((f) => f.type === "user") ?? null,
  };
}
