/**
 * Short-lived HMAC tokens for internal server-to-server authentication.
 *
 * Use case (PR-O Phase B): the API needs to spin up a Playwright headless
 * browser, point it at the Next.js `/internal/print/instance/[id]` page, and
 * have THAT page's server-side `fetch` of the API instance endpoint succeed
 * without a Clerk session. The API mints a short-lived token tied to the
 * caller's userId and the resource id, the print page passes it back via
 * `Authorization: Bearer internal:<token>`, and the auth plugin recognizes
 * the `internal:` prefix and validates against this module.
 *
 * Format: `<base64url(payload)>.<hex(hmac-sha256)>`
 *   payload = JSON `{ userId, resourceId, exp }` (exp = unix seconds)
 *
 * Signing key: `ENCRYPTION_KEY` (already required for credential encryption,
 * already injected into the API container). This avoids introducing a
 * new env var while still cleanly separating the secret from anything user-
 * facing.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_TTL_SECONDS = 60;
const PREFIX = "internal:";

type InternalTokenPayload = {
  userId: string;
  resourceId: string;
  exp: number;
};

function getKey(): Buffer {
  const key = process.env["ENCRYPTION_KEY"];
  if (!key) throw new Error("ENCRYPTION_KEY is required for internal-token signing");
  return Buffer.from(key, "hex");
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(s: string): Buffer {
  const padding = (4 - (s.length % 4)) % 4;
  const base64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padding);
  return Buffer.from(base64, "base64");
}

/**
 * Mint a short-lived (60 s) token bound to a userId and a single resourceId.
 * The full bearer string returned is `internal:<token>` — pass it as
 * `Authorization: Bearer internal:<token>`.
 */
export function mintInternalToken(userId: string, resourceId: string): string {
  const payload: InternalTokenPayload = {
    userId,
    resourceId,
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
  };
  const payloadB64 = base64UrlEncode(Buffer.from(JSON.stringify(payload), "utf8"));
  const sig = createHmac("sha256", getKey()).update(payloadB64).digest("hex");
  return `${PREFIX}${payloadB64}.${sig}`;
}

/**
 * Verify a `Bearer ...` value. Returns the decoded payload if and only if
 *  - the value starts with `internal:`,
 *  - the HMAC matches,
 *  - the token has not expired.
 * Returns null otherwise (caller should fall through to other auth methods).
 */
export function verifyInternalToken(bearer: string): InternalTokenPayload | null {
  if (!bearer.startsWith(PREFIX)) return null;
  const body = bearer.slice(PREFIX.length);
  const dot = body.lastIndexOf(".");
  if (dot < 0) return null;

  const payloadB64 = body.slice(0, dot);
  const sigHex = body.slice(dot + 1);

  // Constant-time signature compare.
  const expected = createHmac("sha256", getKey()).update(payloadB64).digest("hex");
  if (expected.length !== sigHex.length) return null;
  if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sigHex, "hex"))) return null;

  let payload: InternalTokenPayload;
  try {
    payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8")) as InternalTokenPayload;
  } catch {
    return null;
  }

  if (typeof payload.userId !== "string" || typeof payload.resourceId !== "string") return null;
  if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;

  return payload;
}
