import type { BaseField, BaseViewType, ViewTypeConfig } from "@axon/shared-types";

/**
 * The view types a space may create.
 *
 * This is the full set `ViewRenderer` dispatches. Spaces previously offered
 * only "list" — not because the others were unsupported, but because
 * SavedViewBar hard-filtered to it. `list` is first because it stays the
 * default rendering when no saved view is selected.
 */
export const SPACE_VIEW_TYPES: readonly BaseViewType[] = [
  "list",
  "table",
  "kanban",
  "calendar",
  "timeline",
  "form",
  "pivot",
] as const;

const isLive = (f: BaseField) => !f.deletedAt;
const firstOfType = (fields: BaseField[], ...types: string[]): BaseField | null =>
  fields.find((f) => isLive(f) && types.includes(f.type)) ?? null;

/**
 * Build a `typeConfig` for a newly created view of `type`, or null when the
 * space has no field that makes the type meaningful.
 *
 * Most members of `ViewTypeConfig` carry REQUIRED fields — kanban needs a
 * `groupByFieldId`, calendar a `dateFieldId`, timeline a `startFieldId`, pivot
 * a row dimension and an aggregator. There is therefore no such thing as a
 * blank typed view: a kanban with no group-by field is not an empty board, it
 * is an invalid one. Returning null lets the caller disable the option instead
 * of creating a view that cannot render.
 *
 * The discriminant must equal the view's own `type`; if it does not,
 * ViewRenderer's switch falls through and the view renders as nothing.
 */
export function typeConfigFor(
  type: BaseViewType,
  fields: BaseField[],
): ViewTypeConfig | null {
  switch (type) {
    case "list":
      return { type: "list" };
    case "table":
      return { type: "table" };
    case "kanban": {
      const groupBy = firstOfType(fields, "select");
      return groupBy ? { type: "kanban", groupByFieldId: groupBy.id } : null;
    }
    case "calendar": {
      const date = firstOfType(fields, "date", "datetime");
      return date ? { type: "calendar", dateFieldId: date.id } : null;
    }
    case "timeline": {
      const start = firstOfType(fields, "date", "datetime");
      return start ? { type: "timeline", startFieldId: start.id } : null;
    }
    case "pivot": {
      const row = firstOfType(fields, "select", "multi_select");
      // `count` needs no value field, so it is the only aggregator that always
      // works on a space whose fields are arbitrary.
      return row
        ? { type: "pivot", rowFieldIds: [row.id], aggregator: "count" }
        : null;
    }
    case "form":
      return {
        type: "form",
        visibleFieldIds: fields.filter(isLive).map((f) => f.id),
        // Workspace-only by default. A space's entries are internal data, and
        // a form defaulting to public would expose them on a token URL the
        // moment someone created a view.
        requiresAuth: true,
      };
    default:
      return null;
  }
}

/** The subset of `SPACE_VIEW_TYPES` this space's fields can actually support. */
export function creatableViewTypes(fields: BaseField[]): BaseViewType[] {
  return SPACE_VIEW_TYPES.filter((t) => typeConfigFor(t, fields) !== null);
}

/**
 * The types this space actually offers: allowed by its config AND buildable
 * from its fields. Both gates matter — a calendar the config permits but which
 * has no date field to plot would produce a view that cannot render.
 *
 * Never returns empty: a space that has configured itself into offering
 * nothing still falls back to "list", which needs no particular field. An
 * empty picker would make saved views uncreatable with no way to recover from
 * the UI.
 */
export function offeredViewTypes(
  fields: BaseField[],
  enabled: readonly BaseViewType[],
): BaseViewType[] {
  const out = creatableViewTypes(fields).filter((t) => enabled.includes(t));
  return out.length > 0 ? out : ["list"];
}
