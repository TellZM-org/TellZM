import { describe, expect, it } from "vitest";
import { AuthApiError } from "../../local-auth/auth-fetch";
import { authErrorMessage } from "../messages";

const refusal = (code: string, details?: unknown) => new AuthApiError(code, "English of the API", 400, details);
const wait = (retryAfterSeconds: number) => refusal("AUTH_TOO_MANY_ATTEMPTS", { retryAfterSeconds });

describe("why a request was refused", () => {
  it("names every reason against a password that it knows", () => {
    const err = refusal("AUTH_PASSWORD_REJECTED", { reasons: ["too_short", "new_reason", "common"] });
    expect(authErrorMessage(err, "en")).toBe("Use at least 12 characters. This password is too common.");
    expect(authErrorMessage(refusal("AUTH_PASSWORD_REJECTED"), "en")).toBe("Password not accepted.");
  });

  it.each([
    [1, "Too many attempts. Try again in 1 second."],
    [90, "Too many attempts. Try again in 90 seconds."],
    [91, "Too many attempts. Try again in 2 minutes."],
    [900, "Too many attempts. Try again in 15 minutes."],
  ])("says how long to wait: %i seconds", (seconds, text) => {
    expect(authErrorMessage(wait(seconds), "en")).toBe(text);
  });

  it.each([
    [1, "ثانية واحدة"],
    [2, "ثانيتين"],
    [5, "5 ثوانٍ"],
    [60, "60 ثانية"],
    [120, "دقيقتين"],
    [600, "10 دقائق"],
    [900, "15 دقيقة"],
  ])("has the Arabic number forms: %i seconds", (seconds, text) => {
    expect(authErrorMessage(wait(seconds), "ar")).toContain(`بعد ${text}.`);
  });

  it("without a number, says only to try later", () => {
    expect(authErrorMessage(refusal("AUTH_BUSY"), "en")).toBe("The server is busy. Try again later.");
  });

  it.each(["en", "ar"] as const)("never shows the sentence of the API (%s)", (locale) => {
    expect(authErrorMessage(refusal("SOME_NEW_CODE"), locale)).not.toContain("English of the API");
  });

  it("a request that never arrived is about the connection", () => {
    expect(authErrorMessage(new TypeError("Failed to fetch"), "en")).toContain("cannot be reached");
  });
});
