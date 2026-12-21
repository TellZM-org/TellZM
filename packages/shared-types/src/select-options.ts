import type { SelectOption } from "./base.js";

/** The colours new options get, in turn. */
export const OPTION_COLORS = [
  "#7C6FF7", "#F87171", "#34D399", "#FBBF24", "#60A5FA",
  "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8", "#888884",
] as const;

/** A new option; `position` is the number of options before it. */
export function newSelectOption(label: string, position: number): SelectOption {
  return { id: crypto.randomUUID(), label, color: OPTION_COLORS[position % OPTION_COLORS.length]! };
}
