/**
 * Two rules on the addresses a build contains (spec 081 T075, T078).
 *
 * The second one is easy to break without any test noticing: the build puts a
 * value only where the name is written out, `process.env["NEXT_PUBLIC_X"]`.
 * Through a variable or a helper the browser gets nothing, while a test or the
 * server, where process.env is real, gets the right value.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function sources(folder: string): string[] {
  return readdirSync(path.join(WEB, folder), { withFileTypes: true }).flatMap((entry) => {
    const file = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

// Scripts run in Node, outside the build.
const files = [...sources("src"), ...sources("app"), "middleware.ts"].filter((file) => !file.includes("/scripts/")).map((file) => ({
  file,
  code: readFileSync(path.join(WEB, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""),
}));

describe("addresses in the build", () => {
  it("only api-url.ts reads the address of the API and of the socket server", () => {
    const readers = files.filter(({ code }) => /NEXT_PUBLIC_(?:API|SOCKET)_URL/.test(code)).map(({ file }) => file);
    expect(readers).toEqual(["src/lib/api-url.ts"]);
  });

  it("the name of a NEXT_PUBLIC_ setting is written out where it is read", () => {
    const hidden = files.flatMap(({ file, code }) =>
      code
        .replace(/process\.env(?:\.NEXT_PUBLIC_\w+|\[["']NEXT_PUBLIC_\w+["']\])/g, "")
        .split("\n")
        .filter((line) => /["'`.]NEXT_PUBLIC_\w*["'`\]]?/.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(hidden).toEqual([]);
  });
});
