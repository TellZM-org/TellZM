import type { BaseField, BaseViewConfig, FilterLeaf, FilterTree, SelectOption, SortSpec } from "./base.js";
import { evaluateFormula } from "./base-formula.js";

/**
 * Which rows a view shows, and in which order: formulas are worked out first, then the
 * filter, then the sort. The table in the browser, the CSV file, a shared link and the
 * data API all use this one place, so that nobody is shown a row the view leaves out.
 */

type Row = { values: Record<string, unknown>; createdAt?: string | Date };

export function selectOptions(field: BaseField): SelectOption[] {
  return "options" in field.config ? (field.config.options ?? []) : [];
}

/** The text of an option; a deleted or renamed source keeps the label it had when it was chosen. */
export function optionLabel(field: BaseField, id: unknown): string {
  const cached = "cachedLabels" in field.config ? field.config.cachedLabels : undefined;
  const key = String(id);
  return selectOptions(field).find((o) => o.id === key)?.label ?? cached?.[key] ?? key;
}

/** The option a text stands for: its id, or its label when exactly one option has that label. */
export function resolveSelectOptionId(field: BaseField, text: string): string | undefined {
  const options = selectOptions(field);
  if (options.some((o) => o.id === text)) return text;
  const named = options.filter((o) => o.label === text);
  return named.length === 1 ? named[0]!.id : undefined;
}

const LIST_OPS: ReadonlySet<FilterLeaf["op"]> = new Set(["is_any_of", "is_none_of", "contains_any", "contains_all"]);

/**
 * A condition may hold an option's label where its id belongs, or one value where a list
 * belongs: an older screen saved them so, and people write them so in a data API.
 */
export function normalizeFilterTree(tree: FilterTree, fields: BaseField[]): FilterTree {
  const byId = new Map(fields.map((f) => [f.id, f]));
  return {
    ...tree,
    children: tree.children.map((leaf): FilterLeaf => {
      const field = byId.get(leaf.fieldId);
      if (!field || !leaf.value || !["select", "multi_select", "user", "relation"].includes(field.type)) return leaf;
      const id = (text: string) => resolveSelectOptionId(field, text) ?? text;
      if (LIST_OPS.has(leaf.op)) {
        const values = Array.isArray(leaf.value) ? leaf.value : [leaf.value];
        return { ...leaf, value: values.filter((v): v is string => typeof v === "string").map(id) };
      }
      return typeof leaf.value === "string" ? { ...leaf, value: id(leaf.value) } : leaf;
    }),
  };
}

export function withComputedFormulas<R extends Row>(records: R[], fields: BaseField[]): R[] {
  const formulas = fields.flatMap((f) =>
    f.deletedAt === null && f.config.type === "formula" && f.config.expression ? [{ id: f.id, expression: f.config.expression }] : [],
  );
  if (formulas.length === 0) return records;
  const names = fields.map((f) => ({ id: f.id, name: f.name, type: f.type }));
  return records.map((r) => {
    const values: Record<string, unknown> = { ...r.values };
    for (const { id, expression } of formulas) {
      const out = evaluateFormula(expression, { fields: names, values });
      // The cell takes the prefix off and shows the text as a fault.
      values[id] = out !== null && typeof out === "object" ? `#ERR: ${out.error}` : out;
    }
    return { ...r, values };
  });
}

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
}

/** A person is stored as `{ userId }` and compared by that id. */
function plain(v: unknown): unknown {
  return v !== null && typeof v === "object" && "userId" in v ? v.userId : (v ?? null);
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "string") return b !== "" && Number(b) === a;
  if (typeof a === "string" && typeof b === "number") return a !== "" && Number(a) === b;
  return false;
}

/** Comparisons that need no value. */
export const NO_VALUE_OPS: ReadonlySet<FilterLeaf["op"]> = new Set(["is_empty", "is_true", "is_false"]);

function matches(leaf: FilterLeaf, record: Row): boolean {
  const v = plain(record.values[leaf.fieldId]);
  const want = leaf.value;
  // A condition without its value must not show more than one with a value would.
  if (want == null && !NO_VALUE_OPS.has(leaf.op)) return false;
  const hasAny = () => Array.isArray(want) && want.some((w) => (Array.isArray(v) ? v.includes(w) : same(v, w)));
  const text = (test: (value: string, wanted: string) => boolean) =>
    typeof want === "string" && (Array.isArray(v) ? v : [v]).some((x) => typeof x === "string" && test(x.toLowerCase(), want.toLowerCase()));
  const number = (test: (value: number, wanted: number) => boolean) =>
    typeof v === "number" && typeof want === "number" && test(v, want);

  switch (leaf.op) {
    case "is_empty": return isBlank(v);
    case "equals":
    case "eq":
    case "is": return same(v, want);
    case "neq":
    case "is_not": return !same(v, want);
    case "contains": return text((value, wanted) => value.includes(wanted));
    case "starts_with": return text((value, wanted) => value.startsWith(wanted));
    case "lt": return number((a, b) => a < b);
    case "lte": return number((a, b) => a <= b);
    case "gt": return number((a, b) => a > b);
    case "gte": return number((a, b) => a >= b);
    case "before": return typeof v === "string" && v !== "" && typeof want === "string" && v < want;
    // A day compared with "2026-05-06T00:00:00Z", as some rows hold it, is the same day, not later.
    case "after": return typeof v === "string" && typeof want === "string" && v.slice(0, want.length) > want;
    // "2026-05-06T10:00:00Z" is on "2026-05-06".
    case "on": return typeof v === "string" && typeof want === "string" && v.slice(0, 10) === want.slice(0, 10);
    case "in_range": {
      if (typeof v !== "string" || v === "" || want === null || typeof want !== "object" || Array.isArray(want)) return false;
      return (!want.from || v >= want.from) && (!want.to || v.slice(0, want.to.length) <= want.to);
    }
    case "is_true": return v === true;
    case "is_false": return v === false;
    case "is_any_of":
    case "contains_any": return hasAny();
    case "is_none_of": return Array.isArray(want) && !hasAny();
    case "contains_all": return Array.isArray(v) && Array.isArray(want) && want.every((w) => v.includes(w));
    // A condition nobody knows must not show more than the view would.
    default: return false;
  }
}

export function filterRecords<R extends Row>(records: R[], filter: FilterTree | undefined): R[] {
  if (!filter?.children?.length) return records;
  return records.filter((r) => filter.children.every((leaf) => matches(leaf, r)));
}

function compare(a: unknown, b: unknown, field: BaseField): number {
  if (field.type === "number") return Number(a) - Number(b);
  if (field.type === "checkbox") return (a ? 1 : 0) - (b ? 1 : 0);
  if (field.type === "select") {
    const place = (v: unknown) => {
      const i = selectOptions(field).findIndex((o) => o.id === v);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    if (place(a) !== place(b)) return place(a) - place(b);
  }
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(plain(a)).localeCompare(String(plain(b)));
}

/** Empty values stand last in both directions. */
export function sortRecords<R extends Row>(records: R[], sort: SortSpec | undefined, fields: BaseField[]): R[] {
  if (!sort?.length) return records;
  const byId = new Map(fields.map((f) => [f.id, f]));
  return [...records].sort((x, y) => {
    for (const { fieldId, direction } of sort) {
      if (fieldId === "__createdAt") {
        const a = x.createdAt ? new Date(x.createdAt).getTime() : 0;
        const b = y.createdAt ? new Date(y.createdAt).getTime() : 0;
        if (a !== b) return direction === "desc" ? b - a : a - b;
        continue;
      }
      const field = byId.get(fieldId);
      if (!field) continue;
      const a = x.values[fieldId];
      const b = y.values[fieldId];
      if (isBlank(a) || isBlank(b)) {
        if (isBlank(a) && isBlank(b)) continue;
        return isBlank(a) ? 1 : -1;
      }
      const order = compare(a, b, field);
      if (order !== 0) return direction === "desc" ? -order : order;
    }
    return 0;
  });
}

export function rowsOfView<R extends Row>(config: Pick<BaseViewConfig, "filter" | "sort">, records: R[], fields: BaseField[]): R[] {
  const filter = config.filter && normalizeFilterTree(config.filter, fields);
  return sortRecords(filterRecords(withComputedFormulas(records, fields), filter), config.sort, fields);
}

/** The columns in the order the view gives them; a view without a list shows every column. */
export function columnsOfView(config: Pick<BaseViewConfig, "visibleFieldIds">, fields: BaseField[]): BaseField[] {
  const live = fields.filter((f) => f.deletedAt === null);
  if (!config.visibleFieldIds?.length) return live;
  return config.visibleFieldIds.flatMap((id) => live.find((f) => f.id === id) ?? []);
}
