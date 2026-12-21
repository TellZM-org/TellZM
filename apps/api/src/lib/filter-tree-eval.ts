import type { TriggerFilterTree } from "@axon/shared-types";

/**
 * Evaluate a TriggerFilterTree against an arbitrary JSON payload (typically
 * an outbound-events payload's `data` object). Used by the event-bus
 * dispatcher to decide which webhook subscriptions a given event matches.
 *
 * Distinct from the Data Table view-filter evaluator in
 * `apps/api/src/services/base/in-memory-filter.ts` — that one operates on
 * `ProjectedRecord.values` with `fieldId` references. This one accepts
 * arbitrary JSON and resolves `field` paths via JSON-path traversal.
 *
 * NULL / undefined `tree` → returns true (no filter = match every event).
 */
export function evaluateFilterTree(
  tree: TriggerFilterTree | null | undefined,
  data: unknown,
): boolean {
  if (!tree) return true;
  if ("combinator" in tree) {
    if (tree.combinator === "AND") {
      return tree.conditions.every((c) => evaluateFilterTree(c, data));
    }
    return tree.conditions.some((c) => evaluateFilterTree(c, data));
  }
  // Leaf condition
  const fieldValue = resolvePath(data, tree.field);
  return applyComparison(tree.op, fieldValue, tree.value);
}

/**
 * Resolve a dotted JSON path against `data`. Supports nested objects and
 * `[]` notation for array fields (e.g. "metadata.tags[]").
 *
 * Returns `undefined` if any path segment is missing.
 */
function resolvePath(data: unknown, path: string): unknown {
  if (data == null) return undefined;
  // Strip trailing `[]` — it's a hint for the caller, not a structural step.
  const normalized = path.replace(/\[\]$/, "");
  const segments = normalized.split(".");
  let current: unknown = data;
  for (const seg of segments) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

function applyComparison(
  op: string,
  field: unknown,
  value: unknown,
): boolean {
  switch (op) {
    case "=":
      return field === value;
    case "!=":
      return field !== value;
    case ">":
      return numeric(field) > numeric(value);
    case "<":
      return numeric(field) < numeric(value);
    case ">=":
      return numeric(field) >= numeric(value);
    case "<=":
      return numeric(field) <= numeric(value);
    case "in":
      // value MUST be an array; field is matched against any element
      return Array.isArray(value) && value.includes(field);
    case "contains":
      // field MUST be an array (e.g. tags[]) — value must appear in it
      return Array.isArray(field) && (field as unknown[]).includes(value);
    default:
      return false;
  }
}

function numeric(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    // ISO-8601 dates compare lexicographically the same as numerically when
    // the format is consistent — but to be safe, fall through to Date.parse.
    const n = Number(v);
    if (!Number.isNaN(n)) return n;
    const d = Date.parse(v);
    if (!Number.isNaN(d)) return d;
  }
  return Number.NaN;
}
