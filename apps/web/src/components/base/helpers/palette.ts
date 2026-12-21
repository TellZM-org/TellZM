// 058 US 7 — deterministic 12-colour fallback palette for row coloring when
// the chosen select field's options have no declared colours. djb2 hash of
// the option label maps to a fixed palette derived from existing CSS vars.
const PALETTE = [
  "#7C6FF7", // accent
  "#34D399", // success
  "#FBBF24", // warning
  "#F87171", // danger
  "#60A5FA", // info
  "#FB923C", // priority-high
  "#A78BFA", // pastel violet
  "#F9A8D4", // pastel pink
  "#86EFAC", // pastel green
  "#93C5FD", // pastel blue
  "#FCD34D", // pastel amber
  "#94A3B8", // slate
];

export function paletteColorFor(label: string): string {
  if (!label) return PALETTE[0]!;
  // djb2 — fast, stable across runs, not crypto.
  let hash = 5381;
  for (let i = 0; i < label.length; i++) {
    hash = ((hash << 5) + hash + label.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % PALETTE.length;
  return PALETTE[idx]!;
}
