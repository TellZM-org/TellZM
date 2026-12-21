import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  hashPassword,
  verifyPassword,
  verifyAgainstNothing,
  validateNewPassword,
  __setScryptParamsForTests,
} from "../password.service.js";
import { PasswordVerifyBusyError } from "../errors.js";

const FAST = { N: 4096, r: 8, p: 1 };

beforeAll(() => {
  __setScryptParamsForTests(FAST);
});

afterAll(() => {
  __setScryptParamsForTests(null);
});

describe("password.service", () => {
  it("hashes and verifies with stored parameters", async () => {
    const stored = await hashPassword("hunter2-long-enough");
    expect(stored.startsWith("scrypt$")).toBe(true);
    const ok = await verifyPassword("hunter2-long-enough", stored);
    expect(ok.ok).toBe(true);
    expect(ok.needsRehash).toBe(true);
  });

  it("returns ok false for malformed stored rows without throwing", async () => {
    const bad = await verifyPassword("x", "not-a-hash");
    expect(bad).toEqual({ ok: false, needsRehash: false });
    const hugeN = await verifyPassword("x", `scrypt$${2 ** 21}$8$2$${"ab".repeat(16)}$${"cd".repeat(32)}`);
    expect(hugeN.ok).toBe(false);
  });

  it("flags needsRehash when parameters differ from production defaults", async () => {
    const stored = await hashPassword("rehash-me-please-12");
    const parsed = await verifyPassword("rehash-me-please-12", stored);
    expect(parsed.ok).toBe(true);
    expect(parsed.needsRehash).toBe(true);
  });

  it("validateNewPassword enforces length, common list and email rules", () => {
    const ctx = { email: "person@example.test" };
    expect(validateNewPassword("short", ctx)).toContain("too_short");
    expect(validateNewPassword("a".repeat(129), ctx)).toContain("too_long");
    expect(validateNewPassword("password1234", ctx)).toContain("common");
    expect(validateNewPassword("Person@Example.test", ctx)).toContain("matches_email");
    expect(validateNewPassword("person", ctx)).toContain("matches_email_local");
    expect(validateNewPassword("safe-passphrase-7", ctx)).toEqual([]);
  });

  it.each([
    "Password2031!", "P@ssw0rd2031", "Welcome2031!!", "123!qwerty!123", "passwordpassword", "welcome-welcome1",
    "abcabcabcabc", "aaaaaaaaaaaa", "121212121212", "19-12-1990 19", "abcdefghijkl", "1qaz2wsx3edc", "qwertyuiop[]",
  ])("refuses the easy password %s", (password) => {
    expect(validateNewPassword(password, { email: "person@example.test" })).toContain("common");
  });

  it.each(["correct horse battery", "tulip-ladder-42", "my dog eats password", "كلمة مرور طويلة جدا", "xK9#mPq2vL7w"])(
    "accepts %s",
    (password) => {
      expect(validateNewPassword(password, { email: "person@example.test" })).toEqual([]);
    },
  );

  it("verifyAgainstNothing always costs a slot and returns false", async () => {
    const ok = await verifyAgainstNothing("unknown-account-password");
    expect(ok).toBe(false);
  });

  it("queues verify work and throws busy when the queue is full", async () => {
    const stored = await hashPassword("queue-test-password-12");
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < 53; i += 1) {
      pending.push(
        verifyPassword("wrong-but-checks-queue", stored).catch((err: unknown) => err),
      );
    }
    const results = await Promise.all(pending);
    expect(results.some((r) => r instanceof PasswordVerifyBusyError)).toBe(true);
  });
});
