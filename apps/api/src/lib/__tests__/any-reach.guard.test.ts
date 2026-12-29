/**
 * A right with a reach that is asked without the maker of the thing carries a written reason (spec 088, FR-021). The
 * compiler asks for the reason, this test for one that says something.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");

const reasons = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((file) => file.endsWith(".ts") && !file.includes("__tests__"))
  .flatMap((file) => [...readFileSync(join(SRC, file), "utf8").matchAll(/anyReach: (["'`])(.*?)\1/g)].map((m) => ({ file, reason: m[2]!.trim() })));

describe("rights asked at any reach", () => {
  it("finds the places", () => {
    expect(reasons.length).toBeGreaterThan(5);
  });

  it("each says why", () => {
    expect(reasons.filter(({ reason }) => reason.length < 10 || /^open\b/i.test(reason))).toEqual([]);
  });
});
