import { expect, it } from "vitest";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import config from "../../tailwind.config";

/** "bg-accent/10" and some 1,200 others made no CSS at all while the theme colours were plain strings. */
it("every theme colour can be faded", async () => {
  const names = Object.keys(config.theme.extend.colors);
  const html = names.map((name) => `bg-${name} bg-${name}/10`).join(" ");
  const { css } = await postcss([tailwindcss({ ...config, content: [{ raw: html }] } as never)]).process("@tailwind utilities;", { from: undefined });
  for (const name of names) {
    expect(css).toContain(`background-color: var(--color-${name})`);
    expect(css).toContain(`color-mix(in srgb, var(--color-${name}) calc(0.1 * 100%), transparent)`);
  }
});
