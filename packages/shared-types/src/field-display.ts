import type { BaseField } from "./base.js";
import { optionLabel, selectOptions } from "./base-view-rows.js";

export type FieldDisplayContext = {
  /** userId → display name (e-mail when there is no name). A guest's list does not hold everybody (spec 086). */
  userLabels?: Record<string, string>;
  /** `<relationFieldId>:<targetRecordId>` → label */
  relationLabels?: Record<string, string>;
};

/** A day is the same day everywhere; a moment is shown in the reader's own time zone. */
export function dateText(type: "date" | "datetime", value: unknown): string {
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return type === "datetime" ? date.toLocaleString() : date.toLocaleDateString(undefined, { timeZone: "UTC" });
}

/** A value as plain text: list rows, pivot groups, CSV cells and the search. */
export function formatFieldDisplayText(
  v: unknown,
  field: BaseField,
  ctx: FieldDisplayContext = {},
): string {
  if (v === null || v === undefined || v === "") return "";
  const t = field.type;
  if (t === "select") {
    return optionLabel(field, v);
  }
  if (t === "multi_select" && Array.isArray(v)) {
    return v.map((id) => optionLabel(field, id)).join(";");
  }
  if (t === "user") {
    const uid =
      v && typeof v === "object" && "userId" in (v as object)
        ? String((v as { userId: string }).userId)
        : typeof v === "string"
          ? v
          : null;
    if (!uid) return "";
    return ctx.userLabels?.[uid] ?? "Somebody";
  }
  if (t === "relation") {
    const resolve = (id: unknown): string => {
      if (typeof id !== "string") return String(id ?? "");
      return ctx.relationLabels?.[`${field.id}:${id}`] ?? id;
    };
    if (Array.isArray(v)) return v.map(resolve).filter(Boolean).join(";");
    if (typeof v === "string") return resolve(v);
    if (v && typeof v === "object" && "name" in (v as Record<string, unknown>)) {
      return String((v as Record<string, unknown>).name ?? "");
    }
    return "";
  }
  if (t === "attachment" && Array.isArray(v)) {
    return v
      .map((it) => {
        if (!it || typeof it !== "object") return "";
        const o = it as Record<string, unknown>;
        const name = o.filename ?? o.fileName;
        return typeof name === "string" ? name : "";
      })
      .filter(Boolean)
      .join(";");
  }
  if (t === "checklist" && v && typeof v === "object") {
    const c = v as Record<string, boolean>;
    const total = Object.keys(c).length;
    const done = Object.values(c).filter(Boolean).length;
    return `${done}/${total}`;
  }
  if (t === "date" || t === "datetime") return dateText(t, v);
  if (Array.isArray(v)) return v.map((x) => String(x)).join(";");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
