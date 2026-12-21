import type {
  Condition,
  ConditionOperator,
  ConditionResult,
  WorkflowContext,
} from "@axon/shared-types";

/**
 * Resolves a dot-separated field path against a WorkflowContext.
 * E.g., "task.status" → context.task.status
 */
export function resolveField(field: string, context: WorkflowContext): unknown {
  const parts = field.split(".");
  let current: unknown = context;

  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

const operatorMap: Record<ConditionOperator, (actual: unknown, expected: unknown) => boolean> = {
  equals: (actual, expected) => actual === expected,
  not_equals: (actual, expected) => actual !== expected,

  contains: (actual, expected) => {
    if (typeof actual === "string" && typeof expected === "string") {
      return actual.includes(expected);
    }
    if (Array.isArray(actual)) {
      return actual.includes(expected);
    }
    return false;
  },

  not_contains: (actual, expected) => {
    if (typeof actual === "string" && typeof expected === "string") {
      return !actual.includes(expected);
    }
    if (Array.isArray(actual)) {
      return !actual.includes(expected);
    }
    return true;
  },

  is_empty: (actual) => {
    if (actual === null || actual === undefined || actual === "") return true;
    if (Array.isArray(actual)) return actual.length === 0;
    return false;
  },

  is_not_empty: (actual) => {
    if (actual === null || actual === undefined || actual === "") return false;
    if (Array.isArray(actual)) return actual.length > 0;
    return true;
  },

  greater_than: (actual, expected) => {
    if (typeof actual === "number" && typeof expected === "number") {
      return actual > expected;
    }
    return Number(actual) > Number(expected);
  },

  less_than: (actual, expected) => {
    if (typeof actual === "number" && typeof expected === "number") {
      return actual < expected;
    }
    return Number(actual) < Number(expected);
  },

  is_in: (actual, expected) => {
    if (Array.isArray(expected)) {
      return expected.includes(actual);
    }
    return false;
  },

  not_in: (actual, expected) => {
    if (Array.isArray(expected)) {
      return !expected.includes(actual);
    }
    return true;
  },

  matches_regex: (actual, expected) => {
    try {
      return new RegExp(String(expected)).test(String(actual));
    } catch {
      return false;
    }
  },
};

/**
 * Parses a custom logic expression like "(1 AND 2) OR 3" where numbers
 * are 1-based condition indices. Returns the boolean result.
 */
function evaluateCustomExpression(expression: string, results: boolean[]): boolean {
  // Tokenize: numbers, AND, OR, (, )
  const tokens = expression
    .replace(/\(/g, " ( ")
    .replace(/\)/g, " ) ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  let pos = 0;

  function parseOr(): boolean {
    let left = parseAnd();
    while (pos < tokens.length && tokens[pos]?.toUpperCase() === "OR") {
      pos++;
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }

  function parseAnd(): boolean {
    let left = parsePrimary();
    while (pos < tokens.length && tokens[pos]?.toUpperCase() === "AND") {
      pos++;
      const right = parsePrimary();
      left = left && right;
    }
    return left;
  }

  function parsePrimary(): boolean {
    const token = tokens[pos];
    if (token === "(") {
      pos++;
      const result = parseOr();
      if (tokens[pos] === ")") pos++;
      return result;
    }
    pos++;
    const index = Number(token) - 1; // 1-based → 0-based
    if (index >= 0 && index < results.length) {
      return results[index] ?? false;
    }
    return false;
  }

  return parseOr();
}

export function evaluateConditions(
  conditions: Condition[],
  context: WorkflowContext,
  logic: string,
): { passed: boolean; results: ConditionResult[] } {
  if (conditions.length === 0) {
    return { passed: true, results: [] };
  }

  const results: ConditionResult[] = conditions.map((cond) => {
    const actualValue = resolveField(cond.field, context);
    const evaluator = operatorMap[cond.operator];
    const result = evaluator ? evaluator(actualValue, cond.value) : false;

    return {
      field: cond.field,
      operator: cond.operator,
      value: cond.value,
      actualValue,
      result,
    };
  });

  const boolResults = results.map((r) => r.result);
  let passed: boolean;

  const normalizedLogic = logic.toUpperCase().trim();
  if (normalizedLogic === "AND") {
    passed = boolResults.every(Boolean);
  } else if (normalizedLogic === "OR") {
    passed = boolResults.some(Boolean);
  } else {
    // Custom expression with condition indices
    passed = evaluateCustomExpression(logic, boolResults);
  }

  return { passed, results };
}
