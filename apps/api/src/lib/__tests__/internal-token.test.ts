/**
 * Tests for the short-lived HMAC token used by the API → Playwright print
 * route call (PR-O Phase B). Pure-function tests — no DB, no network.
 *
 * Each test name carries the "this catches X" description in the inline
 * comment above it. If a test ever passes against a deliberately-broken
 * mintInternalToken/verifyInternalToken, it's vacuous and should be removed.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { mintInternalToken, verifyInternalToken } from "../internal-token.js";

beforeAll(() => {
  // ENCRYPTION_KEY is normally set by the runtime container. For the test
  // suite we set a stable test-only key so tokens are reproducible.
  if (!process.env["ENCRYPTION_KEY"]) {
    process.env["ENCRYPTION_KEY"] = "0".repeat(64); // 32 bytes hex
  }
});

describe("internal-token", () => {
  // Catches: mint produces a non-empty `internal:<payload>.<sig>` string.
  // Without the prefix, the auth plugin's `bearer.startsWith("internal:")`
  // gate skips the token entirely and the caller is treated as anonymous.
  it("mintInternalToken returns a token with the internal: prefix and dot-separated parts", () => {
    const token = mintInternalToken("user-123", "instance-xyz");
    expect(token.startsWith("internal:")).toBe(true);
    const body = token.slice("internal:".length);
    expect(body.split(".").length).toBe(2); // payload.signature
  });

  // Catches: round-trip mint → verify. Without this the print page can't
  // authenticate to the API, the route returns 401, and the PDF endpoint
  // hangs at Playwright fetch.
  it("verifyInternalToken returns the original payload for a freshly-minted token", () => {
    const token = mintInternalToken("user-abc", "instance-123");
    // verify expects the full `internal:<...>` form (it strips the prefix itself)
    const payload = verifyInternalToken(token);
    expect(payload).not.toBeNull();
    expect(payload?.userId).toBe("user-abc");
    expect(payload?.resourceId).toBe("instance-123");
  });

  // Catches: verify accepts tokens NOT carrying the internal: prefix.
  // The function returns null for any value that's not internal:-prefixed
  // so the auth plugin can fall through to other Bearer methods (e.g. Clerk).
  it("verifyInternalToken returns null for a value without the internal: prefix", () => {
    expect(verifyInternalToken("clerk_jwt_lookalike")).toBeNull();
    expect(verifyInternalToken("not.even.close")).toBeNull();
    expect(verifyInternalToken("internal:not.real")).toBeNull(); // bad sig
  });

  // Catches: signature tampering. Flipping any byte in the payload or sig
  // must invalidate the token. Without HMAC verification, an attacker who
  // observed one token could mint arbitrary tokens for any userId.
  it("verifyInternalToken rejects a token whose payload was tampered with", () => {
    const token = mintInternalToken("user-abc", "instance-123");
    const body = token.slice("internal:".length);
    const [payload, sig] = body.split(".");
    // Flip a byte in the payload
    const tamperedPayload = (payload!.charAt(0) === "A" ? "B" : "A") + payload!.slice(1);
    expect(verifyInternalToken(`internal:${tamperedPayload}.${sig}`)).toBeNull();
    // Flip a byte in the sig
    const tamperedSig = (sig!.charAt(0) === "0" ? "1" : "0") + sig!.slice(1);
    expect(verifyInternalToken(`internal:${payload}.${tamperedSig}`)).toBeNull();
  });

  // Catches: TTL not enforced. The token's exp claim should refuse stale
  // tokens. Otherwise a token leaked from a network trace would remain
  // valid indefinitely. We can't sleep 60s in a test, so we verify the
  // exp field is in-range and that an expired exp is rejected.
  it("verifyInternalToken rejects a token whose exp has passed", async () => {
    // Mint a token, decode its payload, rewrite exp to the past, re-sign.
    // This proves the verify path actually checks exp (not just signature).
    const past = Math.floor(Date.now() / 1000) - 1;
    const expiredPayload = Buffer.from(JSON.stringify({ userId: "u", resourceId: "r", exp: past }), "utf8");
    const expiredB64 = expiredPayload.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    // Re-sign with the same key the production code uses (process.env.ENCRYPTION_KEY).
    const { createHmac } = await import("node:crypto");
    const sig = createHmac("sha256", Buffer.from(process.env["ENCRYPTION_KEY"]!, "hex")).update(expiredB64).digest("hex");
    expect(verifyInternalToken(`internal:${expiredB64}.${sig}`)).toBeNull();
  });
});
