/**
 * Spec 081, T012: no baked-in TellZM server addresses in the API source.
 *
 * Code that contains `tellzm.com` is allowed only on the list below, each with
 * a reason. New occurrences fail the test, and so do entries no longer needed.
 * Comments and tests are not checked.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LITERAL = /tellzm\.com/g;

type AllowEntry = { file: string; count: number; reason: string };

const ALLOWED: AllowEntry[] = [
  { file: "cloud/site/contact.service.ts", count: 1, reason: "the cloud contact form support inbox fallback" },
  { file: "cloud/demo/services/demo-session.service.ts", count: 2, reason: "the demo visitor's invented email" },
  { file: "cloud/demo/services/seed-workspace.ts", count: 4, reason: "invented demo content" },
];

/** Code without comments: a comment may name the cloud's hosts. `://` does not start a comment. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
}

describe("no hosted server addresses in API source (T012)", () => {
  it("only allow-listed files contain tellzm.com literals, and counts match", () => {
    const files: string[] = [];
    walk(SRC, files);

    const found = new Map<string, number>();
    for (const file of files) {
      const rel = path.relative(SRC, file).split(path.sep).join("/");
      const text = withoutComments(readFileSync(file, "utf8"));
      const count = (text.match(LITERAL) ?? []).length;
      if (count > 0) found.set(rel, count);
    }

    const problems: string[] = [];
    for (const [rel, count] of found) {
      const entry = ALLOWED.find((e) => e.file === rel);
      if (!entry) problems.push(`${rel}: ${count} tellzm.com literal(s), not on the allow-list`);
      else if (entry.count !== count) {
        problems.push(`${rel}: ${count} tellzm.com literal(s), the allow-list says ${entry.count}`);
      }
    }
    for (const entry of ALLOWED) {
      const abs = path.join(SRC, entry.file);
      if (!found.has(entry.file)) {
        if (existsSync(abs)) {
          problems.push(`${entry.file}: on the allow-list but contains no tellzm.com literal any more`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
