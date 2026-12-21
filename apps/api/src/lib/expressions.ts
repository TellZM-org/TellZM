import type { ExpressionContext, VariableBinding } from "@axon/shared-types";
import { addDays, addWeeks, addMonths, format } from "date-fns";

/**
 * Resolve {{variable}} tokens in a string using the expression context.
 * Supports: {{key}}, {{key | upper}}, {{key + Nd}}, {{today}}, {{workspace.name}}, {{project.name}}
 */
export function applyExpressions(input: string, context: ExpressionContext): string {
  return input.replace(/\{\{(.+?)\}\}/g, (_match, expr: string) => {
    const trimmed = expr.trim();

    // Special tokens
    if (trimmed === "today") return format(context.today, "yyyy-MM-dd");
    if (trimmed === "workspace.name") return String(context.workspace?.name ?? "");
    if (trimmed === "project.name") return String(context.project?.name ?? "");

    // Date arithmetic: {{key + Nd}} or {{key - Nd}}
    const dateArithMatch = trimmed.match(/^(\w+)\s*([+-])\s*(\d+)([dwm])$/);
    if (dateArithMatch) {
      const [, varKey, op, amount, unit] = dateArithMatch as [string, string, string, string, string];
      const baseValue = context.variables[varKey];
      if (baseValue === undefined || baseValue === null) return "";
      const baseDate = baseValue instanceof Date ? baseValue : new Date(String(baseValue));
      const delta = op === "-" ? -Number(amount) : Number(amount);
      let result: Date;
      switch (unit) {
        case "w": result = addWeeks(baseDate, delta); break;
        case "m": result = addMonths(baseDate, delta); break;
        default: result = addDays(baseDate, delta); break;
      }
      return format(result, "yyyy-MM-dd");
    }

    // Transform pipe: {{key | transform}}
    const pipeMatch = trimmed.match(/^(\w+)\s*\|\s*(\w+)(?::\"(.+?)\")?$/);
    if (pipeMatch) {
      const [, varKey, transform, formatStr] = pipeMatch as [string, string, string, string | undefined];
      const value = context.variables[varKey];
      if (value === undefined || value === null) return "";
      const strVal = String(value);
      switch (transform) {
        case "upper": return strVal.toUpperCase();
        case "lower": return strVal.toLowerCase();
        case "title": return strVal.replace(/\b\w/g, (c) => c.toUpperCase());
        case "trim": return strVal.trim();
        case "date": {
          const dateVal = value instanceof Date ? value : new Date(strVal);
          return format(dateVal, formatStr ?? "yyyy-MM-dd");
        }
        default: return strVal;
      }
    }

    // User field access: {{user.name}}, {{user.email}}
    const dotMatch = trimmed.match(/^(\w+)\.(\w+)$/);
    if (dotMatch) {
      const [, varKey, field] = dotMatch as [string, string, string];
      const value = context.variables[varKey];
      if (value !== null && value !== undefined && typeof value === "object" && field in (value as Record<string, unknown>)) {
        return String((value as Record<string, unknown>)[field]);
      }
      return "";
    }

    // Simple variable lookup
    const value = context.variables[trimmed];
    if (value === undefined || value === null) return "";
    if (value instanceof Date) return format(value, "yyyy-MM-dd");
    return String(value);
  });
}

/**
 * Resolve variable bindings from parent context to child variable values.
 * Supports 4 binding source types: parent_variable, expression, literal, dynamic_option.
 */
export function resolveVariableBindings(
  bindings: VariableBinding[],
  parentContext: ExpressionContext,
  dynamicOptionOverrides?: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const binding of bindings) {
    const { childVariableKey, source } = binding;

    switch (source.type) {
      case "parent_variable":
        result[childVariableKey] = parentContext.variables[source.key];
        break;
      case "expression":
        result[childVariableKey] = applyExpressions(source.expr, parentContext);
        break;
      case "literal":
        result[childVariableKey] = source.value;
        break;
      case "dynamic_option":
        if (dynamicOptionOverrides) {
          result[childVariableKey] = dynamicOptionOverrides[source.field];
        }
        break;
    }
  }

  return result;
}
