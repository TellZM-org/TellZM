/**
 * Signed thumbnail addresses (spec 078, review round R5).
 *
 * `/thumbnails/:whiteboardId.svg` is necessarily public — an `<img>` tag
 * cannot send a sign-in header — but a drawing can hold private content and
 * the whiteboard id appears in page URLs and embeds. The route therefore
 * demands a signature that only this API can mint, and the addresses handed
 * to clients are minted here.
 *
 * ONE builder for the whole API: `thumbnailUrlFor`. Every place that used to
 * concatenate `/thumbnails/<id>.svg?...` by hand must go through it.
 *
 * Address shape (unchanged prefix, signed suffix):
 *   /thumbnails/<id>.svg?v=<updatedAt ms>&exp=<unix seconds>&sig=<hex>
 *
 * `exp` is the END of the NEXT UTC day. All addresses built during one UTC
 * day share the same exp, so an address is stable for a whole day (the
 * browser cache keeps working) and lives 24–48 hours from minting.
 *
 * `sig` is HMAC-SHA256 over `thumbnail:<id>:<exp>` with a key DERIVED from
 * the existing ENCRYPTION_KEY (HMAC-SHA256(ENCRYPTION_KEY, "thumbnail-url-v1"))
 * — the raw key is never used directly, and no new env var or dependency is
 * introduced. The same derivation pattern the rest of the API uses for
 * ENCRYPTION_KEY-adjacent keys (lib/internal-token.ts reads the env var the
 * same way).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const KEY_DERIVATION_LABEL = "thumbnail-url-v1";
const DAY_SECONDS = 24 * 60 * 60;

/**
 * Null when ENCRYPTION_KEY is not configured (or is not usable hex). Signing
 * then fails SOFT: no address is minted and no signature verifies, so a
 * whiteboard simply shows no thumbnail. Building a whiteboard response must
 * never throw because of a preview image.
 */
function signingKey(): Buffer | null {
  const raw = process.env["ENCRYPTION_KEY"];
  if (!raw) return null;
  const key = Buffer.from(raw, "hex");
  if (key.length < 16) return null;
  return createHmac("sha256", key).update(KEY_DERIVATION_LABEL).digest();
}

/** Unix seconds at the END of the UTC day after `now` (24–48h out). */
export function endOfNextUtcDay(now: Date = new Date()): number {
  const dayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.floor(dayStartMs / 1000) + 2 * DAY_SECONDS;
}

function signatureFor(id: string, exp: number): string | null {
  const key = signingKey();
  if (!key) return null;
  return createHmac("sha256", key).update(`thumbnail:${id}:${exp}`).digest("hex");
}

/**
 * THE builder for client-facing thumbnail addresses. `?v=<updatedAt>` keeps
 * the existing cache-buster semantics; `exp` + `sig` authorise the fetch.
 * Returns null only when no signing key is configured.
 */
export function thumbnailUrlFor(row: { id: string; updatedAt: Date }): string | null {
  const exp = endOfNextUtcDay();
  const sig = signatureFor(row.id, exp);
  if (sig === null) return null;
  return `/thumbnails/${row.id}.svg?v=${row.updatedAt.getTime()}&exp=${exp}&sig=${sig}`;
}

/**
 * Route-side verification. True only when `exp`/`sig` are present and
 * well-formed, `exp` is still in the future, and the signature matches —
 * compared with `timingSafeEqual`. Missing, malformed, expired or wrong all
 * return false, and the caller answers the same 404 a missing thumbnail gets.
 */
export function verifyThumbnailSignature(
  id: string,
  exp: string | undefined,
  sig: string | undefined,
): boolean {
  if (!exp || !sig) return false;
  if (!/^\d{1,12}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const expNum = Number(exp);
  if (expNum * 1000 < Date.now()) return false;
  const expectedHex = signatureFor(id, expNum);
  if (expectedHex === null) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const presented = Buffer.from(sig, "hex");
  return expected.length === presented.length && timingSafeEqual(expected, presented);
}
