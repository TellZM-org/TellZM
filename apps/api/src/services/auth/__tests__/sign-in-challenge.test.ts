import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { issueSignInChallenge, passwordFingerprint, verifySignInChallenge } from "../sign-in-challenge.js";
import { issueSessionToken, verifySessionTokenSignature } from "../session-token.js";

const now = new Date("2026-05-01T10:00:00Z");
const after = (seconds: number) => new Date(now.getTime() + seconds * 1000);

describe("sign-in challenge", () => {
  beforeEach(() => vi.stubEnv("AUTH_SECRET", "test-auth-secret-at-least-32-characters-long"));
  afterEach(() => vi.unstubAllEnvs());

  it("lasts five minutes and names the person and the password", () => {
    const challenge = issueSignInChallenge({ userId: "u1", passwordHash: "scrypt$a" }, now);
    expect(verifySignInChallenge(challenge, after(299))).toEqual({
      userId: "u1",
      passwordFingerprint: passwordFingerprint("scrypt$a"),
    });
    expect(verifySignInChallenge(challenge, after(306))).toBeNull();
  });

  it("never passes as a session token, nor the reverse", () => {
    const challenge = issueSignInChallenge({ userId: "u1", passwordHash: "scrypt$a" }, now);
    const { token } = issueSessionToken({ sub: "s", sid: "1", firstFactorAt: now, secondFactorAt: null }, now);
    expect(verifySessionTokenSignature(challenge, now)).toBeNull();
    expect(verifySignInChallenge(token, now)).toBeNull();
    expect(verifySessionTokenSignature(token, now)).not.toBeNull();
  });
});
