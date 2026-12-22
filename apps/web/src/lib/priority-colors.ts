/**
 * Text colour on a bar filled with a priority's colour. High and medium are
 * bright in both themes and take black; the others are bright on dark and deep
 * on light, so their text follows the theme. `theme-contrast.test.ts` checks
 * every pair.
 */
export const PRIORITY_FILL_TEXT: Record<string, "text-bg" | "text-black"> = {
  URGENT: "text-bg",
  HIGH: "text-black",
  MEDIUM: "text-black",
  LOW: "text-bg",
  NONE: "text-bg",
};
