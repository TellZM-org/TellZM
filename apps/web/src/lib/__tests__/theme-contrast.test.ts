import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PRIORITY_FILL_TEXT } from "../priority-colors";

type ThemeTokens = Record<string, string>;

function parseThemeBlock(css: string, selector: string): ThemeTokens {
  const re = new RegExp(`${selector.replace(/\./g, "\\.")}\\s*\\{([^}]+)\\}`, "m");
  const block = css.match(re)?.[1] ?? "";
  const tokens: ThemeTokens = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*(--color-[\w-]+):\s*(#[0-9A-Fa-f]{6})\s*;/);
    if (m) tokens[m[1]!] = m[2]!;
  }
  return tokens;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixHex(fg: string, bg: string, fgWeight: number): string {
  const [fr, fgG, fb] = hexToRgb(fg);
  const [br, bgG, bb] = hexToRgb(bg);
  const w = fgWeight;
  const mix = (a: number, b: number) => Math.round(a * w + b * (1 - w));
  const toHex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${toHex(mix(fr, br))}${toHex(mix(fgG, bgG))}${toHex(mix(fb, bb))}`;
}

const globalsPath = resolve(__dirname, "../../../app/globals.css");
const globalsCss = readFileSync(globalsPath, "utf8");
const dark = parseThemeBlock(globalsCss, ":root");
const light = parseThemeBlock(globalsCss, "html.light");

const white = "#FFFFFF";

type Pair = { name: string; fg: string; bg: string };

/** Matches Tailwind `bg-token/NN` (NN% of the token over the surface beneath). */
function tintSurface(tokens: ThemeTokens, token: string, opacity: number, base = "surface"): string {
  return mixHex(tokens[token]!, tokens[`--color-${base}`]!, opacity);
}

function pairsForTheme(theme: "dark" | "light", tokens: ThemeTokens): Pair[] {
  const bg = tokens["--color-bg"]!;
  const surface = tokens["--color-surface"]!;
  const surface2 = tokens["--color-surface-2"]!;
  const muted = tokens["--color-text-muted"]!;
  const text = tokens["--color-text"]!;
  const accent = tokens["--color-accent"]!;
  const accentFill = tokens["--color-accent-fill"]!;
  const accentHoverFill = tokens["--color-accent-hover-fill"]!;
  const success = tokens["--color-success"]!;
  const warning = tokens["--color-warning"]!;
  const danger = tokens["--color-danger"]!;
  const info = tokens["--color-info"]!;
  const dangerFill = tokens["--color-danger-fill"]!;

  const semantic: Pair[] = ["success", "warning", "danger", "info"].flatMap((kind) => {
    const fg = tokens[`--color-${kind}`]!;
    return [
      { name: `${kind} on bg`, fg, bg },
      { name: `${kind} on surface`, fg, bg: surface },
      { name: `${kind} on surface-2`, fg, bg: surface2 },
      { name: `${kind} on ${kind}/10 tint`, fg, bg: tintSurface(tokens, `--color-${kind}`, 0.1) },
    ];
  });

  const priorityBars: Pair[] = Object.entries(PRIORITY_FILL_TEXT).map(([priority, textClass]) => ({
    name: `timeline bar, priority ${priority}`,
    fg: textClass === "text-black" ? "#000000" : bg,
    bg: tokens[`--color-priority-${priority.toLowerCase()}`]!,
  }));

  return [
    { name: "white on accent fill (buttons)", fg: white, bg: accentFill },
    { name: "white on accent hover fill", fg: white, bg: accentHoverFill },
    { name: "white on danger fill", fg: white, bg: dangerFill },
    { name: "notification unread count on danger fill", fg: white, bg: dangerFill },
    { name: "muted on bg", fg: muted, bg },
    { name: "muted on surface", fg: muted, bg: surface },
    { name: "muted on surface-2", fg: muted, bg: surface2 },
    { name: "placeholder on surface-2", fg: muted, bg: surface2 },
    { name: "text on surface", fg: text, bg: surface },
    { name: "text on surface-2", fg: text, bg: surface2 },
    { name: "Active badge", fg: success, bg: tintSurface(tokens, "--color-success", 0.1) },
    { name: "page background as text on solid success (On Track badge)", fg: bg, bg: success },
    { name: "page background as text on solid warning (Stale badge)", fg: bg, bg: warning },
    { name: "Admin badge", fg: accent, bg: tintSurface(tokens, "--color-accent", 0.15) },
    { name: "Archive row action", fg: muted, bg: surface },
    { name: "accent on surface (selected menu)", fg: accent, bg: surface },
    { name: "This device label", fg: accent, bg: surface },
    { name: "danger on danger/10 (dialog button)", fg: danger, bg: tintSurface(tokens, "--color-danger", 0.1) },
    { name: "solid success button, hovered", fg: bg, bg: tintSurface(tokens, "--color-success", 0.9) },
    { name: "solid warning button, hovered", fg: bg, bg: tintSurface(tokens, "--color-warning", 0.9) },
    ...priorityBars,
    ...semantic,
  ];
}

describe("theme colour contrast (WCAG 2.1 AA 4.5:1)", () => {
  for (const [theme, tokens] of [
    ["dark", dark],
    ["light", light],
  ] as const) {
    it(`${theme} theme token pairs`, () => {
      const failures: string[] = [];
      for (const pair of pairsForTheme(theme, tokens)) {
        const ratio = contrastRatio(pair.fg, pair.bg);
        if (ratio < 4.5) {
          failures.push(`${pair.name}: ${ratio.toFixed(2)} (${pair.fg} on ${pair.bg})`);
        }
      }
      expect(failures, failures.join("\n")).toEqual([]);
    });
  }
});