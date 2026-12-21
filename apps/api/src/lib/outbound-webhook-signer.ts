import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Sign an outbound webhook body for delivery to n8n (or any external
 * subscriber). Receivers verify by re-computing the HMAC using the shared
 * `secret` from their WebhookEndpoint record.
 *
 * Algorithm: HMAC-SHA256 over the raw request body, hex-encoded.
 * Header: `X-Axon-Signature: sha256=<hex>`
 */
export function signBody(secret: string, body: string): string {
  const mac = createHmac("sha256", secret).update(body).digest("hex");
  return `sha256=${mac}`;
}

/**
 * Constant-time signature verification. Used by inbound webhook receivers
 * (only relevant if Axon ever consumes its own outbound events, but exported
 * for symmetry + tests).
 */
export function verifySignature(secret: string, body: string, header: string): boolean {
  if (!header.startsWith("sha256=")) return false;
  const expected = signBody(secret, body);
  if (expected.length !== header.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(header));
  } catch {
    return false;
  }
}
