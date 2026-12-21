export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "axon.theme";

/**
 * Resolves a stored preference + OS hint to a concrete theme to apply.
 *
 * Per spec FR-005 + clarification Q3: when no explicit choice is stored, follow
 * the OS appearance hint; fall back to dark when the OS hint is unavailable.
 * Per FR-014: an explicit "light" or "dark" choice always overrides the OS hint.
 */
export function resolveTheme(
  stored: ThemePreference | null | undefined,
  osPrefersDark: boolean | null,
): ResolvedTheme {
  if (stored === "light") return "light";
  if (stored === "dark") return "dark";
  // stored is "system" or null/undefined → follow OS
  if (osPrefersDark === false) return "light";
  return "dark"; // covers osPrefersDark === true and osPrefersDark === null
}

/**
 * Applies the resolved theme to the document by toggling the `.light` class
 * on `<html>` and setting a `data-theme` attribute for libraries that read it.
 *
 * Safe to call repeatedly — idempotent.
 */
export function applyTheme(html: HTMLElement, theme: ResolvedTheme): void {
  if (theme === "light") {
    html.classList.add("light");
  } else {
    html.classList.remove("light");
  }
  html.dataset.theme = theme;
}

/**
 * Reads the current OS dark-mode preference. Returns null when no hint is available.
 */
export function readOsPrefersDark(): boolean | null {
  if (typeof window === "undefined" || !window.matchMedia) return null;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}
