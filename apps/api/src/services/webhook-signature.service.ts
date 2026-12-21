import { decryptString } from "../lib/crypto.js";

/**
 * Resolve the secret a WebhookEndpoint's signatures must be verified (or
 * produced) with — spec 078.
 *
 * `secretEnc` (AES-256-GCM via lib/crypto.ts encryptString, ENCRYPTION_KEY)
 * is authoritative when set; the plain `secret` column is transitional and
 * only used by rows the backfill hasn't filled yet. A secretEnc that fails
 * to decrypt is a hard failure — never fall back silently to the plain
 * value, otherwise a rotated secret could be bypassed with the stale one.
 */
export type ResolvedWebhookSecret =
  | { ok: true; secret: string }
  | { ok: false; reason: string };

export function resolveWebhookSecret(
  endpoint: { secret: string; secretEnc: string | null },
): ResolvedWebhookSecret {
  if (!endpoint.secretEnc) {
    return { ok: true, secret: endpoint.secret };
  }
  const key = process.env["ENCRYPTION_KEY"] || "";
  if (!key) {
    return { ok: false, reason: "ENCRYPTION_KEY not configured" };
  }
  try {
    return { ok: true, secret: decryptString(endpoint.secretEnc, key) };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
