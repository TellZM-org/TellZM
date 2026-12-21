export function evaluateCondition(
  condition: { variable: string; operator: string; value?: unknown },
  variableValues: Record<string, unknown>
): boolean {
  const actual = variableValues[condition.variable];
  const expected = condition.value;

  switch (condition.operator) {
    case "is_empty":
      return actual === undefined || actual === null || actual === "";
    case "is_not_empty":
      return actual !== undefined && actual !== null && actual !== "";
    case "=":
      return compare(actual, expected) === 0;
    case "!=":
      return compare(actual, expected) !== 0;
    case ">":
      return compare(actual, expected) > 0;
    case "<":
      return compare(actual, expected) < 0;
    case ">=":
      return compare(actual, expected) >= 0;
    case "<=":
      return compare(actual, expected) <= 0;
    case "contains":
      return String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    default:
      return false;
  }
}

function compare(a: unknown, b: unknown): number {
  if (a === undefined || a === null) return b === undefined || b === null ? 0 : -1;
  if (b === undefined || b === null) return 1;

  const numA = toNumber(a);
  const numB = toNumber(b);
  if (numA !== null && numB !== null) return numA - numB;

  const dateA = toDate(a);
  const dateB = toDate(b);
  if (dateA !== null && dateB !== null) return dateA.getTime() - dateB.getTime();

  return String(a).toLowerCase().localeCompare(String(b).toLowerCase());
}

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Number(v);
    return isNaN(n) ? null : n;
  }
  return null;
}

function toDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

type Condition = { blockPosition: number; variable: string; operator: string; value?: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asCondition(value: unknown): Condition | null {
  if (!isRecord(value) || typeof value.blockPosition !== "number") return null;
  return {
    blockPosition: value.blockPosition,
    variable: String(value.variable),
    operator: String(value.operator),
    value: value.value,
  };
}

/**
 * The blocks a page made from a template keeps. A condition addresses a block
 * by its index in the template version's blocks (`blockPosition`); when it is
 * false that block is left out, and so is what follows it until a block whose
 * level `getHeadingLevel` reads is the same or higher (it reads a `headingN`
 * type or a top-level `level`, not the `props.level` of a stored heading row).
 * The blocks are read in the one block format first (spec 079, T047), which
 * keeps every block at its index.
 */
export function filterBlockTree<T>(
  blocks: T[],
  conditions: unknown[],
  variableValues: Record<string, unknown>
): T[] {
  const conditionMap = new Map<number, Condition>();
  for (const c of conditions) {
    const condition = asCondition(c);
    if (condition) conditionMap.set(condition.blockPosition, condition);
  }

  const result: T[] = [];
  let skipping = false;
  let skipLevel = -1;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    const headingLevel = getHeadingLevel(block);

    if (skipping && headingLevel !== null && headingLevel <= skipLevel) {
      skipping = false;
    }

    const cond = conditionMap.get(i);
    if (cond) {
      if (!evaluateCondition(cond, variableValues)) {
        skipping = true;
        skipLevel = headingLevel ?? 999;
        continue;
      }
    }

    if (!skipping) {
      result.push(block);
    }
  }

  return result;
}

function getHeadingLevel(block: unknown): number | null {
  if (!isRecord(block)) return null;
  const type = block.type ?? (isRecord(block.props) ? block.props.type : undefined);
  if (typeof type === "string" && type.startsWith("heading")) {
    const level = parseInt(type.replace("heading", ""), 10);
    return isNaN(level) ? null : level;
  }
  if (block.level && typeof block.level === "number") return block.level;
  return null;
}
