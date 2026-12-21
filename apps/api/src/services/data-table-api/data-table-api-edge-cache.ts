// CDN/edge caching headers for public Data Table API read responses (opt-in).
import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ResolvedEndpoint } from "./data-table-api-read.service.js";

/** Seconds of CDN cache for this endpoint, or 0 when edge caching must not apply. */
export function effectiveEdgeCacheSeconds(endpoint: ResolvedEndpoint): number {
  if (endpoint.accessMode !== "public") return 0;
  const n = endpoint.edgeCacheSeconds;
  if (n == null || n <= 0) return 0;
  return n;
}

/** Strong ETag from the exact JSON bytes Fastify will serialize for `body`. */
export function strongEtagForJsonBody(body: unknown): string {
  const json = JSON.stringify(body);
  const hash = createHash("sha1").update(json).digest("hex");
  return `"${hash}"`;
}

/**
 * Send a successful read body, applying public Cache-Control + ETag when the
 * endpoint is public and edgeCacheSeconds > 0. Returns 304 when If-None-Match
 * matches. When edge caching is off, leaves Cache-Control unset (route onSend
 * hook sets no-store).
 */
export function sendReadWithEdgeCache(
  reply: FastifyReply,
  request: FastifyRequest,
  endpoint: ResolvedEndpoint,
  body: unknown,
): FastifyReply {
  const edgeSec = effectiveEdgeCacheSeconds(endpoint);
  if (edgeSec <= 0) {
    return reply.send(body);
  }

  const etag = strongEtagForJsonBody(body);
  reply.header("Cache-Control", `public, max-age=${edgeSec}, s-maxage=${edgeSec}`);
  reply.header("ETag", etag);
  reply.header("Vary", "Accept-Encoding");

  const inm = request.headers["if-none-match"];
  const reqTag = Array.isArray(inm) ? inm[0] : inm;
  if (reqTag && reqTag === etag) {
    return reply.status(304).send();
  }

  return reply.send(body);
}
