/**
 * Resolve a form field's column-span class for a 12-column grid, supporting
 * both the legacy `columnSpan` (6/3/2) and the preferred `width` ("full" |
 * "1/2" | "1/3" | "1/4") properties.
 */

export type FieldWidth = "full" | "1/2" | "1/3" | "1/4";

export function resolveWidth(field: { width?: FieldWidth; columnSpan?: number }): FieldWidth {
  if (field.width) return field.width;
  if (field.columnSpan === 6) return "full";
  if (field.columnSpan === 3) return "1/2";
  if (field.columnSpan === 2) return "1/3";
  if (field.columnSpan === 1) return "1/4";
  return "full";
}

export function widthToColClass(w: FieldWidth): string {
  switch (w) {
    case "full": return "col-span-12";
    case "1/2":  return "col-span-12 sm:col-span-6";
    case "1/3":  return "col-span-12 sm:col-span-4";
    case "1/4":  return "col-span-12 sm:col-span-3";
  }
}
