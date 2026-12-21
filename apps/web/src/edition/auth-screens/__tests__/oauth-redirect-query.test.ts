// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readRedirectTarget } from "../read-redirect";

describe("OAuth sign-in return URL", () => {
  it("keeps the whole query string through redirect_url (community sign-in leave path)", () => {
    const origin = "https://app.example.test";
    const authorize =
      "/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fclient.test%2Fcb&state=s%2B1";
    const encoded = encodeURIComponent(authorize);
    Object.defineProperty(window, "location", {
      value: { origin, search: `?redirect_url=${encoded}`, pathname: "/sign-in" },
      writable: true,
    });
    expect(readRedirectTarget("/")).toBe(authorize);
  });
});
