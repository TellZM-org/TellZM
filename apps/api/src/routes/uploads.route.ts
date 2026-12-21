/**
 * Serves uploads back through the object store (the system default) — or
 * local disk, the dev fallback when no store is configured (see
 * file-upload.service.ts).
 *
 * Public by design, exactly like `/thumbnails/`: the path contains a 32-hex
 * random name that is unguessable, which is the same protection the S3 path
 * relies on when the bucket is public-read. Attachment URLs are embedded in
 * `<img>` tags and opened in new tabs, neither of which can carry an
 * Authorization header, so requiring auth here would break rendering.
 *
 * Anything that isn't a generated key shape is rejected before it reaches the
 * store; on the disk fallback the resolved path is also re-checked against
 * the upload root.
 */

import type { FastifyInstance } from "fastify";
import { error } from "../lib/response.js";
import { diskConfig, getObject, systemDefaultConfig } from "../services/storage/object-store.js";

/** Keys we generate: `<workspaceId>/<32 hex>.<ext>`. */
const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FILENAME = /^[a-f0-9]{32}\.[a-z0-9]{1,8}$/;

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/plain",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export default async function uploadsRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { workspaceId: string; filename: string } }>(
    "/uploads/:workspaceId/:filename",
    async (request, reply) => {
      const { workspaceId, filename } = request.params;
      if (!WORKSPACE_ID.test(workspaceId) || !FILENAME.test(filename)) {
        return reply.status(404).send(error("NOT_FOUND", "File not found"));
      }

      const obj = await getObject(
        systemDefaultConfig() ?? diskConfig(),
        `${workspaceId}/${filename}`,
      );
      if (obj === null) return reply.status(404).send(error("NOT_FOUND", "File not found"));

      const ext = filename.slice(filename.lastIndexOf(".") + 1);
      return reply
        .header("Content-Type", CONTENT_TYPES[ext] ?? "application/octet-stream")
        .header("Content-Length", String(obj.body.length))
        .header("Content-Disposition", "inline")
        // Names are random and content never changes under a given name.
        .header("Cache-Control", "public, max-age=31536000, immutable")
        // Don't let a stored file execute in our origin's context.
        .header("X-Content-Type-Options", "nosniff")
        .send(obj.body);
    },
  );
}
