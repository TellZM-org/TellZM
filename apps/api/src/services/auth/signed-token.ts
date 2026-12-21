import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { AuthSecretConfigError } from "./errors.js";

const CLOCK_TOLERANCE_SECONDS = 5;

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");

/** Each kind of token has a key of its own, so one can never pass as another. */
export type SignedTokenKind = "tellzm-local-session-jwt-v1" | "tellzm-local-sign-in-challenge-v1";

export const AUTH_SECRET_MIN_LENGTH = 32;

function signature(kind: SignedTokenKind, signedPart: string): Buffer {
  const secret = process.env["AUTH_SECRET"];
  if (!secret) throw new AuthSecretConfigError("missing");
  if (secret.length < AUTH_SECRET_MIN_LENGTH) throw new AuthSecretConfigError("too_short");
  const key = Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), kind, 32));
  return createHmac("sha256", key).update(signedPart).digest();
}

function decodeSegment(segment: string): Buffer | null {
  const bytes = Buffer.from(segment, "base64url");
  return bytes.length > 0 && bytes.toString("base64url") === segment ? bytes : null;
}

export function signClaims(
  kind: SignedTokenKind,
  claims: Record<string, unknown>,
  lifeSeconds: number,
  now: Date,
): { token: string; expiresAt: Date } {
  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + lifeSeconds;
  const body = Buffer.from(JSON.stringify({ ...claims, iat, exp }), "utf8").toString("base64url");
  const signedPart = `${HEADER}.${body}`;
  return {
    token: `${signedPart}.${signature(kind, signedPart).toString("base64url")}`,
    expiresAt: new Date(exp * 1000),
  };
}

/** The claims of a token with a correct signature and time, or null. Any other header is refused. */
export function readSignedClaims(
  kind: SignedTokenKind,
  token: string,
  now: Date,
): (Record<string, unknown> & { iat: number; exp: number }) | null {
  const [header, body, sig, ...rest] = token.split(".");
  if (header !== HEADER || !body || !sig || rest.length > 0) return null;
  const given = decodeSegment(sig);
  const bodyBytes = decodeSegment(body);
  if (!given || !bodyBytes) return null;
  let expected: Buffer;
  try {
    expected = signature(kind, `${header}.${body}`);
  } catch {
    return null;
  }
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(bodyBytes.toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null || Array.isArray(claims)) return null;
  const { iat, exp } = claims as Record<string, unknown>;
  if (typeof iat !== "number" || !Number.isInteger(iat)) return null;
  if (typeof exp !== "number" || !Number.isInteger(exp)) return null;
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (nowSeconds >= exp + CLOCK_TOLERANCE_SECONDS || iat > nowSeconds + CLOCK_TOLERANCE_SECONDS) return null;
  return { ...(claims as Record<string, unknown>), iat, exp };
}
