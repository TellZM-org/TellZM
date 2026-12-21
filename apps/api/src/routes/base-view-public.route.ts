// 058 US 13 — public read-only route for shared BaseViews. No auth, rate-limited.
import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { clientAddress } from "../lib/client-address.js";
import * as svc from "../services/base/base-view-share.service.js";

export default async function baseViewPublicRoute(fastify: FastifyInstance) {
  // GET /v/:token — anonymous, no Clerk session, no workspace bleed.
  fastify.get<{ Params: { token: string } }>(
    "/v/:token",
    {
      // 058 T085 — per-IP rate limit (60/min, 1k/hour); reuses the global limiter
      // backed by Redis so distinct workers share the bucket.
      config: {
        rateLimit: {
          max: 60,
          timeWindow: "1 minute",
        },
      },
    },
    async (request, reply) => {
      // Cache control — revoked tokens must immediately 404.
      reply.header("Cache-Control", "no-store");

      const resolved = await svc.resolveByToken(fastify.prisma, request.params.token);
      if (!resolved) return reply.status(404).send(error("NOT_FOUND", "Share not found"));

      // 058 T086 — anonymous access log (PageView-style pattern, separate table).
      try {
        await fastify.prisma.baseViewShareAccess.create({
          data: {
            shareId: resolved.shareId,
            // clientAddress, not request.ip: on the production hosting
            // platform request.ip is an edge node shared by many visitors
            // (spec 078 T020).
            ip: clientAddress(request),
            userAgent: request.headers["user-agent"] ?? null,
            referrer: (request.headers.referer ?? request.headers.referrer ?? null) as string | null,
          },
        });
      } catch {
        // Telemetry must never block the response.
      }

      const { view, fields, records } = resolved;
      return reply.send(success({ view, fields, records }));
    },
  );
}
