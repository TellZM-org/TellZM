import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The status colours are bright in the dark theme and deep in the light one, so
 * white or black text on them is unreadable in one of the two. `text-bg` turns
 * with the theme. Tints (`bg-success/10`) are not meant.
 */
const SOLID = /(?<![\w:-])bg-(?:success|warning|info)(?![\w/-])/;
const FIXED_TEXT = /(?<![\w:-])text-(?:white|black)(?![\w/-])/;

const web = resolve(__dirname, "../../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("text on solid status colours", () => {
  it("is never fixed white or black", () => {
    const files = [join(web, "src"), join(web, "app")].flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) => (SOLID.test(line) && FIXED_TEXT.test(line) ? [`${relative(web, file)}:${i + 1}`] : [])),
    );
    expect(found, "use text-bg on a solid status colour").toEqual([]);
  });
});
