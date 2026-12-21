// Serves whiteboard / diagram thumbnails as SVG. Thumbnails are read through
// thumbnail-storage.service (the object store by default, local disk as the
// dev fallback).
//
// The route is allow-listed in auth.plugin.ts PUBLIC_PREFIXES because an
// `<img>` tag cannot send a sign-in header — but a drawing can hold private
// content and the id appears in page URLs and embeds, so a bare id no longer
// suffices (spec 078, review R5): every address must carry `exp` + `sig`,
// minted by services/diagram/thumbnail-url.service.ts. A request whose
// signature is missing, malformed, expired or wrong gets the SAME 404 body a
// missing thumbnail gets, BEFORE any storage or database read — so the id
// alone (crawlers, referrer leaks, embed copies) no longer reads anything.
//
// Cache headers: short max-age, now `private` (signed addresses are
// per-deployment secrets and must not sit in shared caches). Clients keep
// updating the `?v=<updatedAt>` query string when the thumbnail changes;
// within a UTC day the signed suffix is identical, so the cache keeps
// working and the address silently rotates at day boundaries.
import type { FastifyInstance } from "fastify";
import { error } from "../lib/response.js";
import type { Scene } from "@axon/shared-types";
import { generateThumbnailSvg, isOldThumbnail } from "../services/diagram/thumbnail.service.js";
import { readThumbnail, writeThumbnail } from "../services/diagram/thumbnail-storage.service.js";
import { verifyThumbnailSignature } from "../services/diagram/thumbnail-url.service.js";

export default async function thumbnailsRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { whiteboardId: string }; Querystring: { exp?: string; sig?: string } }>(
    "/thumbnails/:whiteboardId.svg",
    async (request, reply) => {
      const id = request.params.whiteboardId;
      // CUID guard: keep crawler probes off the signature path. Real CUIDs
      // are 25 chars, lowercase letters + digits, starting with `c`.
      if (!/^c[a-z0-9]{20,40}$/.test(id)) {
        return reply.status(400).send(error("VALIDATION_ERROR", "Invalid id"));
      }

      // Signature gate — before ANY storage or database read. Every failure
      // shape (missing exp/sig, malformed, expired, wrong signature, signed
      // for another id) answers exactly like a missing thumbnail.
      const { exp, sig } = request.query;
      if (!verifyThumbnailSignature(id, exp, sig)) {
        return reply.status(404).send(error("NOT_FOUND", "Thumbnail not found"));
      }

      let svg = await readThumbnail(id);
      if (!svg || isOldThumbnail(svg)) {
        // Self-heal: the stored thumbnail is gone (e.g. ephemeral disk wiped
        // on redeploy), or from the renderer that drew no words. Rebuild from the saved scene. Reachable only with a
        // valid signature.
        const wb = await fastify.prisma.whiteboard.findUnique({
          where: { id },
          select: { scene: true, deletedAt: true },
        });
        if (!wb || wb.deletedAt) {
          return reply.status(404).send(error("NOT_FOUND", "Thumbnail not found"));
        }
        svg = generateThumbnailSvg(wb.scene as unknown as Scene);
        await writeThumbnail(id, svg).catch(() => {});
      }

      return reply
        .header("Content-Type", "image/svg+xml; charset=utf-8")
        // SVG is an active document when navigated to directly. The CSP
        // sandbox (spec 078 T070) strips scripts/origins even if stored
        // bytes from an older renderer were poisoned; inline style stays
        // allowed so benign thumbnails keep their fills.
        .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
        .header("X-Content-Type-Options", "nosniff")
        // 5 minutes; library list embeds `?v=<updatedAt>` to bust on edits.
        // `private` — the signed URL is a bearer capability and must not be
        // retained by shared caches.
        .header("Cache-Control", "private, max-age=300")
        .send(svg);
    },
  );
}
