import { describe, it, expect } from "vitest";
import { extractAuthClaims } from "../auth.plugin.js";

describe("extractAuthClaims", () => {
  it("reads fva and sid from a Clerk payload", () => {
    const c = extractAuthClaims({ fva: [2426, -1], sid: "sess_1", sub: "user_1" });
    expect(c.fva).toEqual([2426, -1]);
    expect(c.sid).toBe("sess_1");
  });

  it("returns nulls when the claims are absent", () => {
    const c = extractAuthClaims({ sub: "user_1" });
    expect(c.fva).toBeNull();
    expect(c.sid).toBeNull();
  });

  it("rejects a malformed fva rather than trusting it", () => {
    // A non-pair fva must not be read as "second factor verified".
    expect(extractAuthClaims({ fva: "nonsense" }).fva).toBeNull();
    expect(extractAuthClaims({ fva: [1] }).fva).toBeNull();
    expect(extractAuthClaims({ fva: ["a", "b"] }).fva).toBeNull();
  });

  it("ignores a non-string sid", () => {
    expect(extractAuthClaims({ sid: 42 }).sid).toBeNull();
  });
});
