/**
 * Spec 081 T061: `company.create(` only in insertCompany and named allow-list sites.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const WRITE = /\.company\s*\.\s*create\s*\(/g;

type AllowEntry = { file: string; sites: number; reason: string };

const ALLOWED: AllowEntry[] = [
  { file: "services/company-insert.service.ts", sites: 1, reason: "single insert path" },
  { file: "scripts/seed-authz-pair.ts", sites: 1, reason: "dev authz fixture seed" },
  { file: "scripts/verify-mcp-isolation.ts", sites: 2, reason: "dev isolation script" },
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules" || name === "dist") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
}

function exempt(rel: string): boolean {
  return rel.includes("/__tests__/") || rel.startsWith("ee/") || rel.startsWith("cloud/");
}

describe("company row writers (T061)", () => {
  it("only allow-listed files call company.create outside tests and cloud/ee trees", () => {
    const files: string[] = [];
    walk(SRC, files);
    const found = new Map<string, number>();
    for (const file of files) {
      const rel = path.relative(SRC, file).split(path.sep).join("/");
      if (exempt(rel)) continue;
      const count = (readFileSync(file, "utf8").match(WRITE) ?? []).length;
      if (count > 0) found.set(rel, count);
    }
    const problems: string[] = [];
    for (const [rel, count] of found) {
      const entry = ALLOWED.find((e) => e.file === rel);
      if (!entry) problems.push(`${rel}: ${count} company.create( site(s), not on the allow-list`);
      else if (entry.sites !== count) {
        problems.push(`${rel}: ${count} site(s), the allow-list says ${entry.sites}`);
      }
    }
    for (const entry of ALLOWED) {
      // A script that is not published is absent from the public copy.
      if (!found.has(entry.file) && existsSync(path.join(SRC, entry.file))) {
        problems.push(`${entry.file}: on the allow-list but no company.create any more`);
      }
    }
    expect(problems).toEqual([]);
  });
});
