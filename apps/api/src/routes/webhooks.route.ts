import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { success, error } from "../lib/response.js";
import { webhookProcessorQueue } from "../lib/queues.js";
import { resolveWebhookSecret } from "../services/webhook-signature.service.js";
import { filterWebhookHeaders } from "../services/workflow/webhook-event.js";

export default async function webhooksRoute(fastify: FastifyInstance) {
  // Add raw body support for this route
  fastify.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (_request, body, done) => {
      done(null, body);
    },
  );

  // POST /webhooks/inbound/:endpointId — public, no auth, HMAC verified
  fastify.post<{ Params: { endpointId: string } }>(
    "/webhooks/inbound/:endpointId",
    async (request, reply) => {
      const { endpointId } = request.params;

      // Load endpoint
      const endpoint = await fastify.prisma.webhookEndpoint.findUnique({
        where: { id: endpointId },
      });

      if (!endpoint) {
        return reply.status(404).send(error("NOT_FOUND", "Webhook endpoint not found"));
      }

      if (!endpoint.isActive) {
        return reply.status(410).send(error("INACTIVE", "Webhook endpoint is inactive"));
      }

      if (!endpoint.isInbound) {
        return reply.status(400).send(error("BAD_REQUEST", "Endpoint is not configured for inbound webhooks"));
      }

      // HMAC-SHA256 verification
      const signature =
        (request.headers["x-axon-signature"] as string | undefined) ??
        (request.headers["x-hub-signature-256"] as string | undefined) ??
        (request.headers["x-signature"] as string | undefined);

      const rawBody = request.body as Buffer;

      // Spec 078 — unsigned requests are refused before the body is parsed
      // or stored. Legacy endpoints (requireSignature=false, set by the
      // 078 migration's data step) keep accepting unsigned requests until
      // the announced cut-over flips them.
      if (endpoint.requireSignature && !signature) {
        return reply
          .status(401)
          .send(error("SIGNATURE_REQUIRED", "This webhook endpoint requires a signed request."));
      }

      if (signature) {
        // Verify signature if provided
        const resolved = resolveWebhookSecret(endpoint);
        if (!resolved.ok) {
          request.log.error(
            { endpointId: endpoint.id, reason: resolved.reason },
            "Failed to resolve webhook endpoint signing secret — refusing request",
          );
          return reply.status(401).send(error("UNAUTHORIZED", "Invalid webhook signature"));
        }
        const expectedHmac = createHmac("sha256", resolved.secret)
          .update(rawBody)
          .digest("hex");
        const expectedSignature = `sha256=${expectedHmac}`;

        // Normalize: the signature might be just the hex or include the sha256= prefix
        const normalizedSignature = signature.startsWith("sha256=")
          ? signature
          : `sha256=${signature}`;

        if (normalizedSignature.length !== expectedSignature.length) {
          return reply.status(401).send(error("UNAUTHORIZED", "Invalid webhook signature"));
        }

        const isValid = timingSafeEqual(
          Buffer.from(normalizedSignature),
          Buffer.from(expectedSignature),
        );

        if (!isValid) {
          return reply.status(401).send(error("UNAUTHORIZED", "Invalid webhook signature"));
        }
      }

      // Parse body
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        payload = { raw: rawBody.toString("utf8") };
      }

      // Create delivery record
      const delivery = await fastify.prisma.webhookDelivery.create({
        data: {
          endpointId: endpoint.id,
          event: (request.headers["x-axon-event"] as string) ??
            (request.headers["x-github-event"] as string) ??
            "inbound",
          payload: payload as Prisma.InputJsonValue,
          statusCode: 200,
          attempt: 1,
          deliveredAt: new Date(),
        },
      });

      // Enqueue processor job (never block on processing)
      // The headers a workflow may read; credentials and signatures are dropped before they reach Redis.
      // Three attempts, backing off from 5 s: a publish that fails is retried, not lost.
      await webhookProcessorQueue.add(
        "process",
        {
          deliveryId: delivery.id,
          endpointId: endpoint.id,
          payload,
          headers: filterWebhookHeaders(request.headers),
        },
        { attempts: 3, backoff: { type: "exponential", delay: 5000 } },
      );

      return reply.status(200).send(success({ received: true, deliveryId: delivery.id }));
    },
  );
}
