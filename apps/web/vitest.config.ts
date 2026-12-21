import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { configDefaults, defineConfig } from "vitest/config";

// Some suites are written for Node's built-in runner (`import test from
// "node:test"`) and run under `tsx --test` in scripts/gates.sh. vitest can't
// load node:test in its jsdom environment, so leave those files to tsx.
// Detected by content so a new node:test file can't break the vitest gate.
const webRoot = dirname(fileURLToPath(import.meta.url));

/** Vitest has no built-in multi-target tsconfig paths — mirror `@edition/*` order. */
function editionPathsPlugin(): Plugin {
  const prefix = "@edition/";
  const suffixes = [".tsx", ".ts", ""];
  const roots = [join(webRoot, "src/cloud/edition"), join(webRoot, "src/edition")];

  function resolveEditionFile(rel: string): string | null {
    for (const root of roots) {
      for (const suf of suffixes) {
        const candidate = join(root, rel + suf);
        if (existsSync(candidate)) return candidate;
      }
    }
    return null;
  }

  return {
    name: "edition-paths",
    enforce: "pre",
    resolveId(source) {
      if (!source.startsWith(prefix)) return null;
      const file = resolveEditionFile(source.slice(prefix.length));
      return file ?? null;
    },
  };
}

function nodeTestFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : nodeTestFiles(p);
    return /\.test\.tsx?$/.test(e.name) && /from\s+["']node:test["']/.test(readFileSync(p, "utf8")) ? [relative(webRoot, p)] : [];
  });
}

export default defineConfig({
  plugins: [editionPathsPlugin()],
  // apps/web/tsconfig.json sets `jsx: "preserve"` for Next's SWC pipeline.
  // esbuild (vitest's transpiler) cannot execute "preserve" JSX directly, so
  // pure-.ts vitest tests here have always worked while any .tsx test with a
  // JSX literal failed to parse. Overriding esbuild's jsx mode here — rather
  // than in tsconfig.json — keeps Next's own build (which needs "preserve")
  // untouched.
  oxc: false,
  esbuild: {
    jsx: "automatic",
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    // The large-page tests take seconds of CPU; on a busy machine vitest's 5 s and 10 s fail them.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // app/**/__tests__ holds page tests kept beside their route (spec 079 T069).
    include: ["src/**/__tests__/**/*.test.{ts,tsx}", "app/**/__tests__/**/*.test.{ts,tsx}"],
    // e2e/ holds the Playwright browser checks (spec 079 Phase 14): never collected here.
    exclude: [...configDefaults.exclude, "e2e/**", ...nodeTestFiles(join(webRoot, "src")), ...nodeTestFiles(join(webRoot, "app"))],
  },
});
