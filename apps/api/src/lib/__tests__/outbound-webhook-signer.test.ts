import { describe, expect, it } from "vitest";
import { signBody, verifySignature } from "../outbound-webhook-signer.js";

describe("outbound-webhook-signer", () => {
  it("produces a stable HMAC-SHA256 hex signature with sha256= prefix", () => {
    const sig = signBody("test-secret", '{"event":"task.created"}');
    expect(sig.startsWith("sha256=")).toBe(true);
    expect(sig.length).toBe("sha256=".length + 64); // 64 hex chars for SHA-256
  });

  it("same body + secret produces the same signature", () => {
    const a = signBody("s", "body");
    const b = signBody("s", "body");
    expect(a).toBe(b);
  });

  it("different secret produces different signature", () => {
    const a = signBody("s1", "body");
    const b = signBody("s2", "body");
    expect(a).not.toBe(b);
  });

  it("different body produces different signature", () => {
    const a = signBody("s", "body1");
    const b = signBody("s", "body2");
    expect(a).not.toBe(b);
  });

  it("verifySignature accepts matching signature", () => {
    const body = '{"event":"task.created","data":{"id":"t-1"}}';
    const sig = signBody("secret", body);
    expect(verifySignature("secret", body, sig)).toBe(true);
  });

  it("verifySignature rejects mismatched signature", () => {
    expect(verifySignature("secret", "body", "sha256=deadbeef")).toBe(false);
  });

  it("verifySignature rejects wrong-prefix header", () => {
    expect(verifySignature("secret", "body", "md5=anything")).toBe(false);
  });
});
