import type { FilterLeaf, ProjectedRecord } from "@axon/shared-types";

/**
 * Evaluate a single FilterLeaf against an in-memory ProjectedRecord.
 * Used by system-table adapters for any leaf the underlying service can't push down.
 */
export function evaluateLeafInMemory(leaf: FilterLeaf, record: ProjectedRecord): boolean {
  const raw = record.values[leaf.fieldId];
  const { op, value } = leaf;

  if (op === "is_empty") return raw === null || raw === undefined;

  if (raw === null || raw === undefined) return false;

  switch (op) {
    case "equals":
    case "eq":
    case "is":
    case "on":
      return raw === value;
    case "neq":
    case "is_not":
      return raw !== value;
    case "contains":
      return typeof raw === "string" && typeof value === "string" && raw.includes(value);
    case "starts_with":
      return typeof raw === "string" && typeof value === "string" && raw.startsWith(value);
    case "lt":
    case "before":
      return (raw as number | string) < (value as number | string);
    case "lte":
      return (raw as number | string) <= (value as number | string);
    case "gt":
    case "after":
      return (raw as number | string) > (value as number | string);
    case "gte":
      return (raw as number | string) >= (value as number | string);
    case "in_range":
      if (value && typeof value === "object" && "from" in value && "to" in value) {
        const v = raw as string | number;
        return (
          v >= (value as { from: string | number }).from &&
          v <= (value as { to: string | number }).to
        );
      }
      return false;
    case "is_any_of":
      return Array.isArray(value) && (value as unknown[]).includes(raw);
    case "contains_any":
      if (Array.isArray(raw) && Array.isArray(value)) {
        const set = new Set(value as unknown[]);
        return (raw as unknown[]).some((v) => set.has(v));
      }
      return false;
    case "contains_all":
      if (Array.isArray(raw) && Array.isArray(value)) {
        const set = new Set(raw as unknown[]);
        return (value as unknown[]).every((v) => set.has(v));
      }
      return false;
    case "is_true":
      return raw === true;
    case "is_false":
      return raw === false;
    default:
      return false;
  }
}
