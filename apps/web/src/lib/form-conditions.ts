/**
 * Client-side form condition evaluator.
 *
 * Evaluates ConditionRule against current form values to determine
 * field visibility, required-ness, validation, and disable state.
 * Adapted from the server-side workflow condition-evaluator.ts pattern.
 */

import type { ConditionRule, FieldCondition, FormConditionOperator } from "@axon/shared-types";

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
};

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

/**
 * Evaluate a single condition against form values.
 */
function evaluateCondition(cond: FieldCondition, values: Record<string, unknown>): boolean {
  const actual = values[cond.field];
  const fn = operators[cond.operator];
  return fn ? fn(actual, cond.value) : false;
}

/**
 * Evaluate a ConditionRule (array of conditions + logic) against form values.
 * Returns true if the rule passes.
 */
export function evaluateRule(rule: ConditionRule | undefined, values: Record<string, unknown>): boolean {
  if (!rule || !rule.conditions || rule.conditions.length === 0) return true;

  const results = rule.conditions.map(c => evaluateCondition(c, values));
  const logic = (rule.logic ?? "AND").toUpperCase().trim();

  if (logic === "AND") return results.every(Boolean);
  if (logic === "OR") return results.some(Boolean);
  return evaluateCustomExpression(logic, results);
}

/**
 * Compute field states (visible, required, disabled) for all fields
 * given current form values. Returns a map of field key → state.
 */
export type FieldState = {
  visible: boolean;
  required: boolean;
  disabled: boolean;
  validationError?: string;
};

export function computeFieldStates(
  fields: { key: string; required: boolean; visibilityRule?: ConditionRule; requiredRule?: ConditionRule; disableRule?: ConditionRule; validationRule?: { rule: ConditionRule; regex?: string; message?: string } }[],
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
