import type { FilterLeaf } from "@axon/shared-types";

// Conditions and pages of a view on the columns of a system table, as part of the database query. Filtered afterwards, a page
// would come out short and a person who sees few projects would miss entries (spec 086).

/** For a column that cannot be asked this: no row matches. Leaving the condition out would show too many. */
const NOTHING = { in: [] };

type TextCondition =
  | { equals: string }
  | { not: string }
  | { in: string[] }
  | { contains: string; mode: "insensitive" }
  | { startsWith: string; mode: "insensitive" };

export function textCondition({ op, value }: FilterLeaf): TextCondition {
  if (op === "is_any_of" && Array.isArray(value)) return { in: value };
  if (typeof value !== "string") return NOTHING;
  switch (op) {
    case "equals":
    case "eq":
    case "is":
      return { equals: value };
    case "neq":
    case "is_not":
      return { not: value };
    case "contains":
      return { contains: value, mode: "insensitive" };
    case "starts_with":
      return { startsWith: value, mode: "insensitive" };
    default:
      return NOTHING;
  }
}

/** For a column with a fixed set of values. An unknown value matches nothing instead of failing the query. */
export function choiceCondition<T extends string>({ op, value }: FilterLeaf, choices: Record<string, T>): { in: T[] } {
  const all = Object.values(choices);
  const named = all.filter((choice) => (Array.isArray(value) ? value.includes(choice) : value === choice));
  if (op === "is_not" || op === "neq") return { in: typeof value === "string" ? all.filter((choice) => !named.includes(choice)) : [] };
  return op === "is" || op === "equals" || op === "eq" || op === "is_any_of" ? { in: named } : NOTHING;
}

type DateCondition = { gte?: Date; gt?: Date; lte?: Date; lt?: Date } | { in: Date[] };

const DAY = 24 * 60 * 60 * 1000;

/** The moment, and for a value without a time ("2027-03-10") the end of that day. */
function moment(value: unknown): { from: Date; end: Date | null } | null {
  if (typeof value !== "string") return null;
  const from = new Date(value);
  if (Number.isNaN(from.getTime())) return null;
  return { from, end: value.length === 10 ? new Date(from.getTime() + DAY) : null };
}

export function dateCondition({ op, value }: FilterLeaf): DateCondition {
  if (op === "in_range") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return NOTHING;
    const [from, to] = [moment(value.from), moment(value.to)];
    if (from === null && to === null) return NOTHING;
    return { ...(from ? { gte: from.from } : {}), ...(to ? upTo(to) : {}) };
  }
  const at = moment(value);
  if (at === null) return NOTHING;
  switch (op) {
    case "on":
    case "is":
    case "equals":
    case "eq": {
      const day = new Date(at.from);
      day.setUTCHours(0, 0, 0, 0);
      return { gte: day, lt: new Date(day.getTime() + DAY) };
    }
    case "before":
    case "lt":
      return { lt: at.from };
    case "lte":
      return upTo(at);
    case "after":
    case "gt":
      return at.end ? { gte: at.end } : { gt: at.from };
    case "gte":
      return { gte: at.from };
    default:
      return NOTHING;
  }
}

function upTo(at: { from: Date; end: Date | null }): { lt: Date } | { lte: Date } {
  return at.end ? { lt: at.end } : { lte: at.from };
}

// ─── Pages ───────────────────────────────────────────────────────────────────

type Page = { cursor?: string; limit: number };

const sizeOf = ({ limit }: Page): number => Math.min(Math.max(Math.floor(limit), 1), 500);

/** One row more than the page, to know whether another page follows. */
export function pageArgs(page: Page): { take: number; cursor?: { id: string }; skip?: number } {
  return { take: sizeOf(page) + 1, ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}) };
}

export function pageOf<T extends { id: string }>(rows: T[], page: Page): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, sizeOf(page));
  return { items, nextCursor: rows.length > items.length ? (items.at(-1)?.id ?? null) : null };
}
