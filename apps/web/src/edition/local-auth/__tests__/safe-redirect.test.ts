import { describe, expect, it } from "vitest";
import { safeRedirect } from "../safe-redirect";

const ORIGIN = "https://app.example.test";
const FALLBACK = "/home";

const ALLOWED: Array<[string, string]> = [
  ["/tasks", "/tasks"],
  ["/tasks?x=1#y", "/tasks?x=1#y"],
  [`${ORIGIN}/tasks`, "/tasks"],
  [`${ORIGIN}/tasks?a=1`, "/tasks?a=1"],
  [`${ORIGIN}/acme/projects/1`, "/acme/projects/1"],
  ["/sign-in/../tasks", "/tasks"],
];

const REFUSED: Array<[string | null | undefined, string]> = [
  [null, FALLBACK],
  [undefined, FALLBACK],
  ["", FALLBACK],
  ["javascript:alert(1)", FALLBACK],
  [" javascript:alert(1)", FALLBACK],
  ["//evil.test/path", FALLBACK],
  ["/\\evil.test/path", FALLBACK],
  ["https:evil.test", FALLBACK],
  ["/%2F/evil.test", FALLBACK],
  ["https://evil.test/path", FALLBACK],
  ["https://app.example.test.evil.test/x", FALLBACK],
  ["https://app.example.test@evil.test/x", FALLBACK],
  ["http://app.example.test:8080/x", FALLBACK],
  ["https://user:pass@app.example.test/x", FALLBACK],
  [`${ORIGIN}/sign-in`, FALLBACK],
  [`${ORIGIN}/sign-in/forgot`, FALLBACK],
  [`${ORIGIN}/sign-up`, FALLBACK],
  ["/Sign-In", FALLBACK],
  ["/sign-in/../sign-in", FALLBACK],
  ["java\tscript:alert(1)", FALLBACK],
];

describe("safeRedirect", () => {
  it.each(ALLOWED)("allows %j → %s", (input, expected) => {
    expect(safeRedirect(input, ORIGIN, FALLBACK)).toBe(expected);
  });

  it.each(REFUSED)("refuses %j → fallback", (input, expected) => {
    expect(safeRedirect(input, ORIGIN, FALLBACK)).toBe(expected);
  });

  it("never returns a path starting with //", () => {
    const result = safeRedirect("/.//evil.test", ORIGIN, FALLBACK);
    expect(result.startsWith("//")).toBe(false);
    expect(result).toBe(FALLBACK);
  });
});
