/**
 * The `tellzm` command must work while Redis is down, and must end by itself. lib/queues.ts opens
 * connections as soon as it is imported, so nothing the command loads may reach it.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^;"']*?\sfrom\s+)?["'](\.[^"']+)["']/gm;

/** How each file was reached, following every import that runs when the file loads. */
function loadedFrom(entries: string[]): Map<string, string | null> {
  const reached = new Map<string, string | null>(entries.map((entry) => [path.join(SRC, entry), null]));
  for (const file of reached.keys()) {
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(STATIC_IMPORT)) {
      const target = path.resolve(path.dirname(file), specifier!).replace(/\.js$/, ".ts");
      if (existsSync(target) && !reached.has(target)) reached.set(target, file);
    }
  }
  return reached;
}

function chain(reached: Map<string, string | null>, file: string): string[] {
  const steps: string[] = [];
  for (let at: string | null | undefined = file; at; at = reached.get(at)) steps.push(path.relative(SRC, at));
  return steps.reverse();
}

describe("what the tellzm command loads", () => {
  const QUEUES = path.join(SRC, "lib/queues.ts");

  it("never reaches the job queues", () => {
    // load.ts imports the built-in sign-in module dynamically, so it is an entry of its own.
    const reached = loadedFrom(["cli/tellzm.ts", "edition/community/local-accounts/index.ts"]);
    expect(reached.size).toBeGreaterThan(20);
    expect(reached.has(QUEUES) ? chain(reached, QUEUES) : []).toEqual([]);
  });

  it("the check itself finds a way to the queues where there is one", () => {
    expect(loadedFrom(["routes/invite-local.route.ts"]).has(QUEUES)).toBe(true);
  });
});
