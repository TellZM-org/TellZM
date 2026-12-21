import { addDays, subDays, addWeeks, addMonths } from "date-fns";

/**
 * Resolves a date expression string into a Date.
 *
 * Supported formats:
 *   "today"       → new Date()
 *   "today+3d"    → addDays(now, 3)
 *   "today-3d"    → subDays(now, 3)
 *   "today+2w"    → addWeeks(now, 2)
 *   "today+1m"    → addMonths(now, 1)
 *
 * Unrecognized expressions return new Date().
 */
export function resolveDateExpression(expr: string): Date {
  const trimmed = expr.trim().toLowerCase();

  if (trimmed === "today") {
    return new Date();
  }

  const match = /^today\s*([+-])\s*(\d+)\s*([dwm])$/.exec(trimmed);
  if (!match) {
    return new Date();
  }

  const sign = match[1] as "+" | "-";
  const amount = Number(match[2]);
  const unit = match[3] as "d" | "w" | "m";
  const now = new Date();

  if (sign === "-") {
    switch (unit) {
      case "d":
        return subDays(now, amount);
      case "w":
        return subDays(now, amount * 7);
      case "m":
        return addMonths(now, -amount);
    }
  }

  switch (unit) {
    case "d":
      return addDays(now, amount);
    case "w":
      return addWeeks(now, amount);
    case "m":
      return addMonths(now, amount);
  }
}
