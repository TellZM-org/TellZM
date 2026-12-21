/**
 * Spec 079, task 7: block rows are written in one place.
 *
 * Reads every non-test `.ts` file under apps/api/src and fails with the list of
 * files that write `PageBlock` rows themselves. Later tasks route every write
 * through the live shared document; that only works while nothing else writes.
 * The allowlist names the files that are the writer (three of them arrive in
 * later tasks).
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const ALLOWED = new Set([
  "services/page/page-block.service.ts",
  "services/page/page-document.service.ts",
  "services/page/live/projection.ts",
  "scripts/convert-page-blocks.ts",
  "scripts/restore-legacy-page-blocks.ts",
]);

const WRITES = [
  "pageBlock.create(",
  "pageBlock.createMany(",
  "pageBlock.update(",
  "pageBlock.updateMany(",
  "pageBlock.upsert(",
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
}

describe("PageBlock row writers", () => {
  it("only the allowed files write PageBlock rows", () => {
    const files: string[] = [];
    walk(SRC, files);
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC, file).split(path.sep).join("/");
      if (ALLOWED.has(rel)) continue;
      const text = readFileSync(file, "utf8");
      const hits = WRITES.filter((w) => text.includes(w));
      if (hits.length > 0) offenders.push(`${rel}: ${hits.join(", ")}`);
    }
    const staleAllowlist: string[] = [];
    for (const rel of ALLOWED) {
      const abs = path.join(SRC, rel);
      if (existsSync(abs)) continue;
      const parts = rel.split("/");
      let parentExists = false;
      for (let i = parts.length - 1; i > 0; i--) {
        if (existsSync(path.join(SRC, parts.slice(0, i).join("/")))) {
          parentExists = true;
          break;
        }
      }
      if (parentExists) staleAllowlist.push(`${rel}: on the allow-list but the file is missing`);
    }
    expect(
      [...offenders, ...staleAllowlist],
      `files that write PageBlock rows outside the block service:\n${[...offenders, ...staleAllowlist].join("\n")}`,
    ).toEqual([]);
  });
});
