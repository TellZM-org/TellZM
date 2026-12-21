/**
 * POST /webhooks/email — bounce and complaint events from the email provider
 * (spec 078 phase 9, T155, R39).
 *
 * The provider (Resend) signs webhook deliveries with Svix — the same scheme
 * as the identity-provider webhook — so verification works the same way:
 * the request body is kept RAW (route-scoped content-type parser, the
 * encapsulation pattern of clerk-webhooks.route.ts) and the signature is
 * verified over the exact received bytes. The Svix verification enforces its
 * own timestamp tolerance, which is what refuses a stale delivery.
 *
 * A permanent bounce or a complaint upserts one EmailSuppression row per
 * affected address (stored lowercased). A transient ("soft") bounce writes
 * nothing — only a permanent bounce and a complaint suppress. Unknown event
 * types are accepted (200) and ignored, so the provider can add kinds
 * without erroring the endpoint.
 *
 * The signing secret is EMAIL_WEBHOOK_SECRET; when it is unset the route
 * answers 503 and writes nothing — every delivery is being refused until
 * the server is configured, which is a server misconfiguration, not a bad
 * caller.
 *
 * No email address is ever logged here.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

declare module "fastify" {
  interface FastifyContextConfig {
    rawBody?: boolean;
  }
}
import { Webhook } from "svix";
import { success, error } from "../lib/response.js";
import { recordProviderSuppression } from "../services/email/suppression.service.js";
import { normalizeEmail } from "../lib/normalize-email.js";

type ProviderEmailEvent = {
  type?: string;
  data?: {
    message_id?: string;
    to?: string | string[];
    /** The provider's bounce description (resend.com/docs/webhooks/emails/bounced):
     *  `type` is Permanent, Transient or Undetermined. */
    bounce?: { type?: string; subType?: string };
  };
};

/** Every address the event names (string or list), lowercased, deduped. */
function eventAddresses(data: ProviderEmailEvent["data"]): string[] {
  const raw = data?.to;
  const list = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  const out: string[] = [];
  for (const entry of list) {
    const email = normalizeEmail(entry);
    if (email !== "" && !out.includes(email)) out.push(email);
  }
  return out;
}

export default async function emailWebhookRoute(fastify: FastifyInstance) {
  // Route-scoped raw-body capture — the provider signs the RAW request
  // bytes; re-serialised JSON can differ from the signed bytes. Same
  // pattern as clerk-webhooks.route.ts: Fastify encapsulates this parser
  // to this plugin's routes only.
  fastify.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (_request, body, done) => {
      done(null, body);
    },
  );

  fastify.post(
    "/webhooks/email",
    {
      config: { rawBody: true },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const secret = process.env["EMAIL_WEBHOOK_SECRET"];
      if (!secret) {
        request.log.error("EMAIL_WEBHOOK_SECRET is not set: refusing email-provider webhook");
        return reply.status(503).send(error("EMAIL_WEBHOOK_NOT_CONFIGURED", "Email webhook is not configured"));
      }

      const svixId = request.headers["svix-id"] as string | undefined;
      const svixTimestamp = request.headers["svix-timestamp"] as string | undefined;
      const svixSignature = request.headers["svix-signature"] as string | undefined;

      if (!svixId || !svixTimestamp || !svixSignature) {
        return reply.status(401).send(error("WEBHOOK_VERIFICATION_FAILED", "Missing webhook signature headers"));
      }

      const wh = new Webhook(secret);
      let event: ProviderEmailEvent;

      try {
        // Verify over the RAW bytes exactly as received — never
        // re-serialise (see clerk-webhooks.route.ts for the reasoning).
        const raw = request.body;
        if (!Buffer.isBuffer(raw) && typeof raw !== "string") {
          return reply.status(401).send(error("WEBHOOK_VERIFICATION_FAILED", "Invalid webhook body"));
        }
        // The Svix verify also enforces the timestamp window, refusing a
        // stale (replayed-late) delivery.
        event = wh.verify(raw, {
          "svix-id": svixId,
          "svix-timestamp": svixTimestamp,
          "svix-signature": svixSignature,
        }) as ProviderEmailEvent;
      } catch {
        return reply.status(401).send(error("WEBHOOK_VERIFICATION_FAILED", "Invalid webhook signature"));
      }

      try {
        const type = event.type ?? "";
        const addresses = eventAddresses(event.data);
        // Message id only — never the address — in logs and stored detail.
        const detail = {
          messageId: typeof event.data?.message_id === "string" ? event.data.message_id : undefined,
          bounceType: typeof event.data?.bounce?.type === "string" ? event.data.bounce.type : undefined,
          bounceSubType: typeof event.data?.bounce?.subType === "string" ? event.data.bounce.subType : undefined,
          eventType: type,
        };

        if (type === "email.bounced" || type === "email.complained") {
          // Only a bounce the provider calls Permanent, and a complaint,
          // suppress. A BOUNCE row stops every mail to the address, billing
          // and security included, so a transient, undetermined or unstated
          // kind must not create one.
          const suppress = type === "email.complained" || detail.bounceType?.toLowerCase() === "permanent";
          if (suppress) {
            const reason = type === "email.complained" ? "COMPLAINT" : "BOUNCE";
            for (const email of addresses) {
              await recordProviderSuppression(fastify.prisma, { email, reason, detail });
            }
          }
          request.log.info({ eventType: type, messageId: detail.messageId, suppressed: suppress }, "email-provider webhook processed");
        } else {
          // Unknown kinds are accepted and ignored (200) — the provider can
          // add event types without erroring the endpoint.
          request.log.info({ eventType: type }, "email-provider webhook event ignored");
        }

        return reply.status(200).send(success({ received: true }));
      } catch (err) {
        request.log.error({ err }, "Error processing email-provider webhook event");
        return reply.status(400).send(error("BAD_REQUEST", "Invalid webhook payload"));
      }
    },
  );
}
