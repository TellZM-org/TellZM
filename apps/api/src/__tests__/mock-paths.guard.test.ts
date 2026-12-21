/**
 * vi.mock() on a path that has no file is ignored without a word: the test then runs against the real
 * module, and a "was not called" assertion passes for the wrong reason. This fails on such a path,
 * which is what a moved file leaves behind.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_CALL = /\bvi\.(?:mock|doMock|importActual)(?:<[^(]*>)?\(\s*(["'])(\.[^"']+)\1/g;

function missingMockTargets(file: string, source: string): string[] {
  return [...source.matchAll(MOCK_CALL)]
    .map((match) => match[2] ?? "")
    .filter((specifier) => {
      const target = path.resolve(path.dirname(file), specifier);
      return !existsSync(target) && !existsSync(target.replace(/\.js$/, ".ts"));
    });
}

describe("mock paths", () => {
  it("every relative path given to vi.mock names an existing file", () => {
    const testFiles = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
      (name) => name.endsWith(".test.ts") && path.join(SRC, name) !== fileURLToPath(import.meta.url),
    );
    expect(testFiles.length).toBeGreaterThan(100);
    const wrong = testFiles.flatMap((name) => {
      const file = path.join(SRC, name);
      return missingMockTargets(file, readFileSync(file, "utf8")).map((target) => `${name}: ${target}`);
    });
    expect(wrong).toEqual([]);
  });

  it("notices a path with no file", () => {
    const file = path.join(SRC, "services", "__tests__", "planted.test.ts");
    expect(missingMockTargets(file, 'vi.mock("../no-such-file.js", () => ({}));')).toEqual(["../no-such-file.js"]);
    expect(missingMockTargets(file, 'vi.mock("../invite.service.js");')).toEqual([]);
  });
});
