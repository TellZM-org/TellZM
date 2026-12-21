/**
 * Server-side form condition evaluator.
 *
 * Evaluates ConditionRule against form values to determine
 * field visibility, required-ness, validation, and disable state.
 * Mirrors the client-side evaluator in apps/web/src/lib/form-conditions.ts.
 */

type FormConditionOperator =
  | "equals" | "not_equals" | "contains" | "not_contains"
  | "is_empty" | "is_not_empty" | "greater_than" | "less_than"
  | "is_in" | "not_in" | "matches_regex"
  // intuitive aliases — these forward to is_in/not_in
  | "in";

type FieldCondition = {
  field: string;
  operator: FormConditionOperator;
  value?: unknown;
};

type ConditionRule = {
  conditions: FieldCondition[];
  logic?: string; // "AND" | "OR" | custom expression like "(1 AND 2) OR 3"
};

const operators: Record<FormConditionOperator, (actual: unknown, expected: unknown) => boolean> = {
  equals: (a, e) => a === e || String(a) === String(e),
  not_equals: (a, e) => a !== e && String(a) !== String(e),
  contains: (a, e) => {
    if (typeof a === "string" && typeof e === "string") return a.toLowerCase().includes(e.toLowerCase());
    if (Array.isArray(a)) return a.includes(e);
    return false;
  },
  not_contains: (a, e) => {
    if (typeof a === "string" && typeof e === "string") return !a.toLowerCase().includes(e.toLowerCase());
    if (Array.isArray(a)) return !a.includes(e);
    return true;
  },
  is_empty: (a) => a === null || a === undefined || a === "" || (Array.isArray(a) && a.length === 0),
  is_not_empty: (a) => a !== null && a !== undefined && a !== "" && !(Array.isArray(a) && a.length === 0),
  greater_than: (a, e) => Number(a) > Number(e),
  less_than: (a, e) => Number(a) < Number(e),
  is_in: (a, e) => Array.isArray(e) && e.includes(a),
  not_in: (a, e) => !Array.isArray(e) || !e.includes(a),
  matches_regex: (a, e) => { try { return new RegExp(String(e)).test(String(a)); } catch { return false; } },
  // Aliases — same impl, accepted as the operator name humans intuitively reach for.
  // Without this, `operator: "in"` silently returned false in edge conditions and
  // left process instances stuck (BLOCKED_NO_TRANSITION). Keep both names supported
  // so any spec written against intuition keeps working.
  in: (a, e) => Array.isArray(e) && e.includes(a),
};

/** Set of every operator name accepted by the evaluator (canonical + aliases). */
export const KNOWN_OPERATORS: ReadonlySet<string> = new Set(Object.keys(operators));

function evaluateCustomExpression(expr: string, results: boolean[]): boolean {
  const tokens = expr.replace(/\(/g, " ( ").replace(/\)/g, " ) ").trim().split(/\s+/).filter(t => t.length > 0);
  let pos = 0;
  function parseOr(): boolean {
    let left = parseAnd();
    while (pos < tokens.length && tokens[pos]?.toUpperCase() === "OR") { pos++; left = left || parseAnd(); }
    return left;
  }
  function parseAnd(): boolean {
    let left = parsePrimary();
    while (pos < tokens.length && tokens[pos]?.toUpperCase() === "AND") { pos++; left = left && parsePrimary(); }
    return left;
  }
  function parsePrimary(): boolean {
    if (tokens[pos] === "(") { pos++; const r = parseOr(); if (tokens[pos] === ")") pos++; return r; }
    const idx = Number(tokens[pos]) - 1; pos++;
    return idx >= 0 && idx < results.length ? results[idx]! : false;
  }
  return parseOr();
}

function evaluateCondition(cond: FieldCondition, values: Record<string, unknown>): boolean {
  const actual = values[cond.field];
  const fn = operators[cond.operator];
  return fn ? fn(actual, cond.value) : false;
}

/**
 * Walk every condition in a rule and return any operators not in KNOWN_OPERATORS.
 * Returned as JSON-path-prefixed entries so callers can build precise validation errors.
 *
 * Distinct from evaluateRule (which returns false silently on unknown operators) —
 * this is the API for fail-loud validation in spec / form save paths.
 */
export function findUnknownOperators(
  rule: ConditionRule | undefined | null,
  pathPrefix = "",
): { path: string; operator: string }[] {
  if (!rule || !Array.isArray(rule.conditions)) return [];
  const out: { path: string; operator: string }[] = [];
  rule.conditions.forEach((c, i) => {
    if (!operators[c.operator as FormConditionOperator]) {
      out.push({ path: `${pathPrefix}.conditions[${i}].operator`, operator: c.operator });
    }
  });
  return out;
}

/**
 * Evaluate a ConditionRule against form values.
 * Returns true if the rule passes (or rule is empty/undefined).
 */
export function evaluateRule(rule: ConditionRule | undefined | null, values: Record<string, unknown>): boolean {
  if (!rule || !rule.conditions || rule.conditions.length === 0) return true;

  const results = rule.conditions.map(c => evaluateCondition(c, values));
  const logic = (rule.logic ?? "AND").toUpperCase().trim();

  if (logic === "AND") return results.every(Boolean);
  if (logic === "OR") return results.some(Boolean);
  return evaluateCustomExpression(logic, results);
}

export type FieldState = {
  visible: boolean;
  required: boolean;
  disabled: boolean;
  validationError?: string;
};

type FieldRulesDef = {
  key: string;
  required: boolean;
  visibilityRule?: ConditionRule;
  requiredRule?: ConditionRule;
  disableRule?: ConditionRule;
  validationRule?: { rule: ConditionRule; regex?: string; message?: string };
};

/**
 * Compute field states for all fields given current form values.
 */
export function computeFieldStates(
  fields: FieldRulesDef[],
  values: Record<string, unknown>,
): Map<string, FieldState> {
  const states = new Map<string, FieldState>();

  for (const field of fields) {
    const visible = evaluateRule(field.visibilityRule, values);
    const dynamicRequired = field.requiredRule ? evaluateRule(field.requiredRule, values) : false;
    const disabled = field.disableRule ? evaluateRule(field.disableRule, values) : false;

    let validationError: string | undefined;
    if (field.validationRule && visible) {
      const shouldValidate = evaluateRule(field.validationRule.rule, values);
      if (shouldValidate && field.validationRule.regex) {
        const val = values[field.key];
        if (val && typeof val === "string" && !new RegExp(field.validationRule.regex).test(val)) {
          validationError = field.validationRule.message ?? "Invalid format";
        }
      }
    }

    states.set(field.key, {
      visible,
      required: visible && (field.required || dynamicRequired),
      disabled,
      validationError,
    });
  }

  return states;
}

/**
 * Validate submission values against field rules server-side.
 * Returns array of validation errors, empty = valid.
 */
export function validateSubmission(
  fields: FieldRulesDef[],
  values: Record<string, unknown>,
): { field: string; message: string }[] {
  const errors: { field: string; message: string }[] = [];
  const states = computeFieldStates(fields, values);

  for (const field of fields) {
    const state = states.get(field.key);
    if (!state || !state.visible) continue;

    const v = values[field.key];
    if (state.required && (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0))) {
      errors.push({ field: field.key, message: `Field '${field.key}' is required` });
    }
    if (state.validationError) {
      errors.push({ field: field.key, message: state.validationError });
    }
  }

  return errors;
}
