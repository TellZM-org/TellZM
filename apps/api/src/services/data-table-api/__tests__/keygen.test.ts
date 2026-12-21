import { describe, it, expect, afterEach } from "vitest";
import { generateToken, generateApiKey, hashKey, verifyKey } from "../keygen.js";

describe("generateToken", () => {
  it("produces unique tokens", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => generateToken()));
    expect(tokens.size).toBe(100);
  });

  it("is sufficiently long (>= 128 bits of entropy, base64url-encoded)", () => {
    const token = generateToken();
    // 192 bits -> 24 bytes -> base64url length of 32 (no padding). Assert a
    // floor well under that so this doesn't over-couple to the exact byte count.
    expect(token.length).toBeGreaterThanOrEqual(22); // 128 bits base64url floor
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/); // URL-safe alphabet only
  });
});

describe("generateApiKey", () => {
  it("produces unique secrets", () => {
    const secrets = new Set(Array.from({ length: 100 }, () => generateApiKey().secret));
    expect(secrets.size).toBe(100);
  });

  it("secrets carry the dtk_ prefix and are sufficiently long", () => {
    const { secret } = generateApiKey();
    expect(secret.startsWith("dtk_")).toBe(true);
    expect(secret.length).toBeGreaterThanOrEqual(26);
  });

  it("prefix is a non-secret slice of the secret, not the whole thing", () => {
    const { secret, prefix } = generateApiKey();
    expect(secret.startsWith(prefix)).toBe(true);
    expect(prefix.length).toBeLessThan(secret.length);
    expect(prefix.length).toBeGreaterThan(0);
  });
});

describe("hashKey / verifyKey", () => {
  it("verifyKey(secret, hashKey(secret)) is true", () => {
    const { secret } = generateApiKey();
    const hash = hashKey(secret);
    expect(verifyKey(secret, hash)).toBe(true);
  });

  it("verifyKey with a wrong secret is false", () => {
    const { secret } = generateApiKey();
    const hash = hashKey(secret);
    const other = generateApiKey().secret;
    expect(verifyKey(other, hash)).toBe(false);
  });

  it("hashKey never returns the plaintext secret", () => {
    const { secret } = generateApiKey();
    const hash = hashKey(secret);
    expect(hash).not.toBe(secret);
    expect(hash).not.toContain(secret);
  });

  it("verifyKey handles a malformed/short hash without throwing", () => {
    const { secret } = generateApiKey();
    expect(() => verifyKey(secret, "not-a-real-hash")).not.toThrow();
    expect(verifyKey(secret, "not-a-real-hash")).toBe(false);
  });

  describe("pepper (P3)", () => {
    const ORIG = process.env["ENCRYPTION_KEY"];
    afterEach(() => {
      if (ORIG === undefined) delete process.env["ENCRYPTION_KEY"];
      else process.env["ENCRYPTION_KEY"] = ORIG;
    });

    it("produces a peppered h2: hash when ENCRYPTION_KEY is set, and round-trips", () => {
      process.env["ENCRYPTION_KEY"] = "test-pepper-secret";
      const { secret } = generateApiKey();
      const hash = hashKey(secret);
      expect(hash.startsWith("h2:")).toBe(true);
      expect(verifyKey(secret, hash)).toBe(true);
      expect(verifyKey(generateApiKey().secret, hash)).toBe(false);
    });

    it("the peppered hash depends on the pepper (different pepper => no verify)", () => {
      process.env["ENCRYPTION_KEY"] = "pepper-A";
      const { secret } = generateApiKey();
      const hash = hashKey(secret);
      process.env["ENCRYPTION_KEY"] = "pepper-B";
      expect(verifyKey(secret, hash)).toBe(false); // wrong pepper can't verify
      // absent pepper can't verify a peppered hash either
      delete process.env["ENCRYPTION_KEY"];
      expect(verifyKey(secret, hash)).toBe(false);
    });

    it("still verifies a legacy plain-SHA-256 hash even when a pepper is set (backward compat)", () => {
      delete process.env["ENCRYPTION_KEY"];
      const { secret } = generateApiKey();
      const legacyHash = hashKey(secret); // no h2: prefix
      expect(legacyHash.startsWith("h2:")).toBe(false);
      process.env["ENCRYPTION_KEY"] = "now-there-is-a-pepper";
      expect(verifyKey(secret, legacyHash)).toBe(true); // old key keeps working
    });
  });
});
