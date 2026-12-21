/**
 * DAG-aware condition evaluator for form-process edges.
 *
 * Extends the Forms v2 condition DSL to support cross-node field references:
 *   $field.<key>       — field on the current (source) node's submission
 *   $node.<ref>.<key>  — field on a completed node's submission
 *
 * Delegates actual operator evaluation to the existing evaluateRule().
 */

import { evaluateRule } from "../../lib/form-conditions.js";

type ConditionRule = {
  conditions: { field: string; operator: string; value: unknown }[];
  logic?: string;
};

type NodeSubmissions = Map<string, Record<string, unknown>>; // nodeRef → values

/**
 * Resolve a field reference against available node submissions.
 *
 * References:
 *   "promotion_required"            → current node values
 *   "$field.promotion_required"     → current node values
 *   "$node.stage_1.department_owner" → stage_1's submission values
 */
function resolveFieldValue(
  fieldRef: string,
  currentValues: Record<string, unknown>,
  nodeSubmissions: NodeSubmissions,
): unknown {
  if (fieldRef.startsWith("$node.")) {
    const parts = fieldRef.slice(6).split(".");
    const nodeRef = parts[0]!;
    const fieldKey = parts.slice(1).join(".");
    const nodeValues = nodeSubmissions.get(nodeRef);
    return nodeValues ? nodeValues[fieldKey] : undefined;
  }
  if (fieldRef.startsWith("$field.")) {
    return currentValues[fieldRef.slice(7)];
  }
  // Plain field key — look in current values
  return currentValues[fieldRef];
}

/**
 * Evaluate a DAG edge condition against node submissions.
 *
 * @param rule       The condition rule from the edge definition
 * @param currentValues  Values from the current (source) node's submission
 * @param nodeSubmissions  Map of completed node refs → their submission values
 * @returns true if the condition passes (edge should fire)
 */
export function evaluateEdgeCondition(
  rule: ConditionRule | undefined | null,
  currentValues: Record<string, unknown>,
  nodeSubmissions: NodeSubmissions,
): boolean {
  if (!rule || !rule.conditions || rule.conditions.length === 0) return true;

  // Build a flat values map by resolving all field references
  const resolvedValues: Record<string, unknown> = {};
  for (const cond of rule.conditions) {
    resolvedValues[cond.field] = resolveFieldValue(cond.field, currentValues, nodeSubmissions);
  }

  // Delegate to the existing evaluator with resolved values
  return evaluateRule(rule as any, resolvedValues);
}

/**
 * Same as evaluateEdgeCondition but also returns a per-condition trace describing
 * what each operator saw and whether it matched. Used by the engine to produce
 * BLOCKED_NO_TRANSITION diagnostics that name the offending field/operator/value.
 */
export function evaluateEdgeConditionTrace(
  rule: ConditionRule | undefined | null,
  currentValues: Record<string, unknown>,
  nodeSubmissions: NodeSubmissions,
): { passed: boolean; conditions: { field: string; operator: string; expected: unknown; actual: unknown; matched: boolean }[] } {
  if (!rule || !rule.conditions || rule.conditions.length === 0) {
    return { passed: true, conditions: [] };
  }

  const trace = rule.conditions.map(c => {
    const actual = resolveFieldValue(c.field, currentValues, nodeSubmissions);
    // Re-use evaluateRule for a single-condition rule so operator semantics stay identical.
    const matched = evaluateRule(
      { conditions: [{ field: c.field, operator: c.operator, value: c.value }], logic: "AND" } as any,
      { [c.field]: actual },
    );
    return { field: c.field, operator: c.operator, expected: c.value, actual, matched };
  });

  // Combine according to rule.logic via evaluateRule for parity with the live evaluator.
  const passed = evaluateEdgeCondition(rule, currentValues, nodeSubmissions);
  return { passed, conditions: trace };
}

/**
 * Collect all submission values from completed nodes into a lookup map.
 */
export function buildNodeSubmissionsMap(
  completedNodes: { nodeRef: string; submissionValues?: Record<string, unknown> }[],
): NodeSubmissions {
  const map: NodeSubmissions = new Map();
  for (const entry of completedNodes) {
    if (entry.submissionValues) {
      map.set(entry.nodeRef, entry.submissionValues);
    }
  }
  return map;
}
