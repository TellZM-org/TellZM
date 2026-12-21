// HMAC-SHA256 signature verification for inbound platform deliveries.
// Mirrors the platform's outbound-webhook-signer with the same algorithm
// + constant-time comparison.

import { createHmac, timingSafeEqual } from "node:crypto";

export function verifySignature(secret: string, body: string, header: string): boolean {
  if (!header.startsWith("sha256=")) return false;
  const expected = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
  if (expected.length !== header.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(header));
  } catch {
    return false;
  }
}
