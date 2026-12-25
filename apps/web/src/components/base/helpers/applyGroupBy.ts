// 058 US 5 — group rows by a field's value. Buckets select/user/date/checkbox.
// Multi_select records appear once per option (one row, multiple groups).
// (none) group is always pinned at the top.
import { format, parseISO, startOfWeek, startOfMonth } from "date-fns";
import type { BaseField, ProjectedRecord, GroupBy } from "@axon/shared-types";
import { optionLabel, selectOptions } from "@axon/shared-types";

export type RecordGroup = {
  key: string;
  label: string;
  records: ProjectedRecord[];
};

const NONE_KEY = "__none__";

export function applyGroupBy(
  records: ProjectedRecord[],
  groupBy: GroupBy,
  fields: BaseField[],
  dateBucket: "day" | "week" | "month" = "month",
  memberNames: Record<string, string> = {},
): RecordGroup[] {
  if (!groupBy?.fieldId) return [];
  const field = fields.find((f) => f.id === groupBy.fieldId);
  if (!field) return [];

  const map = new Map<string, RecordGroup>();
  const ensure = (key: string, label: string) => {
    let g = map.get(key);
    if (!g) {
      g = { key, label, records: [] };
      map.set(key, g);
    }
    return g;
  };

  for (const r of records) {
    const v = r.values[field.id];
    const buckets = bucketsFor(v, field, dateBucket, memberNames);
    if (buckets.length === 0) {
      ensure(NONE_KEY, "(none)").records.push(r);
    } else {
      for (const b of buckets) ensure(b.key, b.label).records.push(r);
    }
  }

  // Order: (none) first, then by field-defined ordering when known, else alpha.
  const out: RecordGroup[] = [];
  const none = map.get(NONE_KEY);
  if (none) out.push(none);

  if (field.type === "select" || field.type === "multi_select") {
    const opts = selectOptions(field);
    for (const opt of opts) {
      const g = map.get(opt.id);
      if (g) out.push(g);
    }
    // unmapped values (data with options not declared) — append alpha.
    const known = new Set([NONE_KEY, ...opts.map((o) => o.id)]);
    [...map.entries()]
      .filter(([k]) => !known.has(k))
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([, g]) => out.push(g));
  } else {
    [...map.entries()]
      .filter(([k]) => k !== NONE_KEY)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([, g]) => out.push(g));
  }

  return out;
}

function bucketsFor(
  v: unknown,
  field: BaseField,
  dateBucket: "day" | "week" | "month",
  memberNames: Record<string, string>,
): Array<{ key: string; label: string }> {
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) return [];
  const t = field.type;
  if (t === "select") {
    return [{ key: String(v), label: optionLabel(field, v) }];
  }
  if (t === "multi_select" && Array.isArray(v)) {
    return v.map((val) => ({ key: String(val), label: optionLabel(field, val) }));
  }
  if (t === "user" && typeof v === "object" && "userId" in v) {
    const id = String(v.userId);
    return [{ key: id, label: memberNames[id] ?? "Somebody" }];
  }
  if (t === "checkbox") {
    return [{ key: v ? "true" : "false", label: v ? "Checked" : "Unchecked" }];
  }
  if (t === "date" || t === "datetime") {
    try {
      // A day without a time is that day here too.
      const d = parseISO(t === "date" ? String(v).slice(0, 10) : String(v));
      if (Number.isNaN(d.getTime())) return [];
      if (dateBucket === "day") {
        const k = format(d, "yyyy-MM-dd");
        return [{ key: k, label: format(d, "MMM d, yyyy") }];
      }
      if (dateBucket === "week") {
        const monday = startOfWeek(d, { weekStartsOn: 1 });
        const k = format(monday, "yyyy-MM-dd");
        return [{ key: k, label: `Week of ${format(monday, "MMM d, yyyy")}` }];
      }
      const m = startOfMonth(d);
      return [{ key: format(m, "yyyy-MM"), label: format(m, "MMM yyyy") }];
    } catch {
      return [];
    }
  }
  return [{ key: String(v), label: String(v) }];
}
