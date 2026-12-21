/**
 * A theme colour that can be faded: `bg-accent/10`, `border-danger/30`. From a plain
 * "var(--color-x)" Tailwind makes no CSS at all for such a class.
 */
function themeColor(name: string) {
  return ({ opacityValue }: { opacityValue?: string }) =>
    // Without a "/NN" Tailwind passes its own variable ("var(--tw-bg-opacity, 1)"): nothing to fade.
    !opacityValue || opacityValue.startsWith("var(")
      ? `var(${name})`
      : `color-mix(in srgb, var(${name}) calc(${opacityValue} * 100%), transparent)`;
}

// Not typed as `Config`: its types do not know that a colour can be a function.
const config = {
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./src/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        bg: themeColor("--color-bg"),
        surface: themeColor("--color-surface"),
        "surface-2": themeColor("--color-surface-2"),
        border: themeColor("--color-border"),
        text: themeColor("--color-text"),
        "text-muted": themeColor("--color-text-muted"),
        accent: themeColor("--color-accent"),
        "accent-hover": themeColor("--color-accent-hover"),
        success: themeColor("--color-success"),
        warning: themeColor("--color-warning"),
        danger: themeColor("--color-danger"),
        info: themeColor("--color-info"),
        "priority-urgent": themeColor("--color-priority-urgent"),
        "priority-high": themeColor("--color-priority-high"),
        "priority-medium": themeColor("--color-priority-medium"),
        "priority-low": themeColor("--color-priority-low"),
        "priority-none": themeColor("--color-priority-none"),
      },
    },
  },
  plugins: [],
};

export default config;
