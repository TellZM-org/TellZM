import type { WorkflowEvent } from "./events.js";

// The `webhook.received` event of an inbound delivery (spec 080, T060, R9). The route
// keeps the headers it forwards to the processor through `filterWebhookHeaders`, so a
// credential or a signature never reaches a job in Redis; the builder filters again.

/** The largest webhook body an event carries inline. Larger bodies are left out (`bodyTooLarge`). */
export const WEBHOOK_BODY_LIMIT_BYTES = 256 * 1024;

/** Headers dropped by exact name: cookies, and the sender's address as a proxy or CDN reports it. */
const DROPPED_HEADERS: ReadonlySet<string> = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "proxy-authorization",
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
  "forwarded",
]);

/**
 * A header whose name contains one of these is a credential or a signature and is dropped:
 * x-gitlab-token, x-api-key, x-shopify-hmac-sha256, x-hub-signature-256, x-axon-signature.
 */
const DROPPED_NAME_PARTS: readonly string[] = [
  "token",
  "secret",
  "key",
  "hmac",
  "auth",
  "signature",
  "password",
  "session",
];

/**
 * The request headers a workflow may read: names lower-cased, multi-value headers joined with
 * ", ", and every credential, signature, cookie and sender-address header left out (the two
 * lists above).
 */
export function filterWebhookHeaders(raw: Record<string, string | string[] | undefined>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    const key = name.toLowerCase();
    if (value === undefined || DROPPED_HEADERS.has(key)) continue;
    if (DROPPED_NAME_PARTS.some((part) => key.includes(part))) continue;
    kept[key] = Array.isArray(value) ? value.join(", ") : value;
  }
  return kept;
}

/** The event for one stored delivery. The publisher fans it out to every rule of the endpoint. */
export function webhookReceivedEvent(input: {
  deliveryId: string;
  workspaceId: string;
  endpointId: string;
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
}): WorkflowEvent {
  const serialised = JSON.stringify(input.body) ?? "";
  const bodyTooLarge = Buffer.byteLength(serialised, "utf8") > WEBHOOK_BODY_LIMIT_BYTES;
  return {
    eventId: `webhook-${input.deliveryId}`,
    type: "webhook.received",
    workspaceId: input.workspaceId,
    actorId: null,
    item: { kind: "webhook", id: input.endpointId },
    data: {
      ...(bodyTooLarge ? {} : { body: input.body }),
      bodyTooLarge,
      headers: filterWebhookHeaders(input.headers),
      deliveryId: input.deliveryId,
    },
  };
}
