// User-Managed Data Table APIs — token + credential utilities (feature 069).
//
// Two distinct kinds of secret live here:
//  - a path token (`generateToken`) that addresses the exposed read route,
//    e.g. `/data-apis/:token/records` — opaque and unguessable, but not
//    hashed at rest (it plays the same role as the BaseViewShare token);
//  - an API key (`generateApiKey`) for the "authenticated" access mode,
//    which IS a credential and therefore must never be stored in plaintext
//    (D2) — only its hash (`hashKey`) is persisted, alongside a short
//    non-secret `prefix` for display in the manager UI.
//
// Node's built-in `crypto` only — no new npm dependency.

import { randomBytes, createHash, createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_BYTES = 24; // 192 bits of entropy, base64url-encoded
const API_KEY_BYTES = 24; // 192 bits of entropy
const API_KEY_PREFIX = "dtk_";
const FORMULA_API_KEY_PREFIX = "fmr_";
const DISPLAY_PREFIX_LEN = 10; // chars of the secret shown in the manager UI

function base64url(buf: Buffer): string {
  return buf.toString("base64url");
}

/**
 * Opaque, URL-safe, high-entropy (192-bit) path token used to address the
 * exposed read route directly (no API key required in "public" mode).
 */
export function generateToken(): string {
  return base64url(randomBytes(TOKEN_BYTES));
}

/**
 * A new API key for "authenticated" access mode.
 *
 * `secret` is shown to the caller exactly once at creation time and never
 * stored — only `hashKey(secret)` is persisted. `prefix` is a short,
 * non-secret slice of the secret (safe to display/log) so a manager UI can
 * show "which key is this" without ever re-displaying the full secret.
 */
export function generateApiKey(): { secret: string; prefix: string } {
  const secret = `${API_KEY_PREFIX}${base64url(randomBytes(API_KEY_BYTES))}`;
  const prefix = secret.slice(0, DISPLAY_PREFIX_LEN);
  return { secret, prefix };
}

/** API key for authenticated formula run endpoints (feature 074). */
export function generateFormulaApiKey(): { secret: string; prefix: string } {
  const secret = `${FORMULA_API_KEY_PREFIX}${base64url(randomBytes(API_KEY_BYTES))}`;
  const prefix = secret.slice(0, DISPLAY_PREFIX_LEN);
  return { secret, prefix };
}

// P3 hardening — pepper the key hash. When a server-side secret is available
// we key an HMAC with it, so a DB-only leak of `keyHash` cannot verify or
// confirm any stolen/guessed key without also stealing the app secret. We
// reuse the already-deployed `ENCRYPTION_KEY` rather than introducing a new
// secret to manage. Peppered hashes are tagged `h2:` so verification stays
// backward-compatible with any pre-existing plain-SHA-256 hash.
const PEPPERED_PREFIX = "h2:";

function pepper(): string | null {
  const p = process.env["ENCRYPTION_KEY"];
  return p && p.length > 0 ? p : null;
}

function legacySha256(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function pepperedHmac(secret: string, key: string): string {
  return createHmac("sha256", key).update(secret, "utf8").digest("hex");
}

function safeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "hex");
  const b = Buffer.from(bHex, "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * One-way hash of an API key secret for storage. Secrets here are
 * high-entropy and machine-generated (never user-chosen/low-entropy), so
 * dictionary/brute-force is not the threat — the pepper defends against a
 * database-only leak. When `ENCRYPTION_KEY` is set, returns a peppered
 * `h2:<hmac>`; otherwise falls back to a plain SHA-256 (dev/test without the
 * secret), which `verifyKey` still accepts.
 */
export function hashKey(secret: string): string {
  const key = pepper();
  return key ? `${PEPPERED_PREFIX}${pepperedHmac(secret, key)}` : legacySha256(secret);
}

/**
 * Constant-time verification of `secret` against a stored `hash`. Handles
 * both schemes: a `h2:`-tagged peppered HMAC (recomputed with `ENCRYPTION_KEY`
 * — if the pepper is absent such a hash can't be verified, returns false) and
 * a legacy plain-SHA-256 hex hash (pre-P3 keys). Never uses string equality —
 * early-byte timing differences would leak information about the stored hash.
 */
export function verifyKey(secret: string, hash: string): boolean {
  if (hash.startsWith(PEPPERED_PREFIX)) {
    const key = pepper();
    if (!key) return false;
    return safeHexEqual(pepperedHmac(secret, key), hash.slice(PEPPERED_PREFIX.length));
  }
  return safeHexEqual(legacySha256(secret), hash);
}
