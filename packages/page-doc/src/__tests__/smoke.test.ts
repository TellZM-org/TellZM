import { describe, expect, it } from "vitest";

describe("@axon/page-doc", () => {
  it("loads its entry point", async () => {
    expect(typeof (await import("../index.js"))).toBe("object");
  });
});
