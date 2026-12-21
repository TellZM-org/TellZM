import { describe, expect, it } from "vitest";
import { pathMissingInThisEdition } from "../site";

describe("community edition auth URLs", () => {
  it("treats /login and /signup as cloud-only (404 in community)", () => {
    expect(pathMissingInThisEdition("/login")).toBe(true);
    expect(pathMissingInThisEdition("/signup")).toBe(true);
    expect(pathMissingInThisEdition("/sign-in")).toBe(false);
  });
});
