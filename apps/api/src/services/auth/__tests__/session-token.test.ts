import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { issueSessionToken, verifySessionTokenSignature } from "../session-token.js";
import { AuthSecretConfigError } from "../errors.js";

const SECRET = "test-auth-secret-at-least-32-characters-long";

describe("session-token", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("issues a token that verifies with expected claims", () => {
    const first = new Date("2026-01-01T00:00:00Z");
    const second = new Date("2026-01-01T00:10:00Z");
    const now = new Date("2026-01-01T00:20:00Z");
    const { token, expiresAt } = issueSessionToken(
      {
        sub: "local_user_1",
        sid: "sess_abc",
        firstFactorAt: first,
        secondFactorAt: second,
      },
      now,
    );
    expect(expiresAt.getTime()).toBe(now.getTime() + 60_000);
    const claims = verifySessionTokenSignature(token, now);
    expect(claims?.sub).toBe("local_user_1");
    expect(claims?.sid).toBe("sess_abc");
    expect(claims?.fva).toEqual([1200, 600]);
    expect(claims?.iss).toBe("tellzm");
  });

  it("uses -1 in fva when second factor is absent", () => {
    const now = new Date("2026-06-01T12:00:00Z");
    const { token } = issueSessionToken(
      {
        sub: "local_u",
        sid: "s1",
        firstFactorAt: new Date(now.getTime() - 30_000),
        secondFactorAt: null,
      },
      now,
    );
    expect(verifySessionTokenSignature(token, now)?.fva).toEqual([30, -1]);
  });

  it("throws when AUTH_SECRET is missing or too short on issue", () => {
    vi.stubEnv("AUTH_SECRET", "");
    expect(() =>
      issueSessionToken({
        sub: "x",
        sid: "y",
        firstFactorAt: new Date(),
        secondFactorAt: null,
      }),
    ).toThrow(AuthSecretConfigError);
    vi.stubEnv("AUTH_SECRET", "short");
    expect(() =>
      issueSessionToken({
        sub: "x",
        sid: "y",
        firstFactorAt: new Date(),
        secondFactorAt: null,
      }),
    ).toThrow(AuthSecretConfigError);
  });

  it("rejects expired tokens beyond clock tolerance", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const { token } = issueSessionToken(
      {
        sub: "local_u",
        sid: "s1",
        firstFactorAt: now,
        secondFactorAt: null,
      },
      now,
    );
    const border = new Date(now.getTime() + 60_000 + 5_000);
    expect(verifySessionTokenSignature(token, border)).toBeNull();
    const inside = new Date(now.getTime() + 60_000 + 4_000);
    expect(verifySessionTokenSignature(token, inside)).not.toBeNull();
  });

  it("rejects tampered tokens at several byte positions", () => {
    const now = new Date();
    const { token } = issueSessionToken(
      {
        sub: "local_u",
        sid: "s1",
        firstFactorAt: now,
        secondFactorAt: null,
      },
      now,
    );
    const chars = [...token];
    const positions = [0, 5, token.length >> 1, token.length - 3];
    for (const pos of positions) {
      const copy = [...chars];
      copy[pos] = copy[pos] === "a" ? "b" : "a";
      expect(verifySessionTokenSignature(copy.join(""), now)).toBeNull();
    }
  });

  it("refuses non-HS256 headers and extra parts", () => {
    const now = new Date();
    const { token } = issueSessionToken(
      {
        sub: "local_u",
        sid: "s1",
        firstFactorAt: now,
        secondFactorAt: null,
      },
      now,
    );
    const noneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const parts = token.split(".");
    expect(verifySessionTokenSignature(`${noneHeader}.${parts[1]}.${parts[2]}`, now)).toBeNull();
    expect(verifySessionTokenSignature(`${token}.extra`, now)).toBeNull();
  });
});
