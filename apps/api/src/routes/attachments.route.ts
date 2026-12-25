import type { FastifyInstance } from "fastify";
import {
  uploadFromBuffer,
  uploadFromUrl,
  deleteAttachment,
  listAttachmentsForTask,
} from "../services/file-upload.service.js";
import { success, error } from "../lib/response.js";

function isServiceError(r: unknown): r is { error: string; message: string } {
  return Boolean(r) && typeof r === "object" && "error" in (r as object);
}

/** Origin to build local-storage URLs from — the host this request arrived
 *  on, so links work on UAT, prod and localhost with no extra config. Behind
 *  Traefik the scheme lives in X-Forwarded-Proto. */
function publicBaseUrlOf(request: {
  headers: Record<string, unknown>;
  protocol: string;
  host: string;
}): string {
  const configured = process.env["FILE_PUBLIC_BASE_URL"];
  if (configured) return configured.replace(/\/$/, "");
  const forwarded = request.headers["x-forwarded-proto"];
  const proto =
    (typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : "") || request.protocol;
  const host = (request.headers["host"] as string | undefined) ?? request.host;
  return `${proto}://${host}`;
}

/** Status of a refused upload to a comment or from an address. */
function uploadStatus(code: string): number {
  if (code === "NOT_FOUND") return 404;
  return code === "FORBIDDEN" || code === "PLAN_LIMIT_EXCEEDED" ? 403 : 400;
}

export default async function attachmentsRoute(fastify: FastifyInstance) {
  // GET /tasks/:taskId/attachments
  fastify.get<{ Params: { taskId: string } }>(
    "/tasks/:taskId/attachments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await listAttachmentsForTask(fastify.prisma, request.user.id, request.params.taskId);
      if (isServiceError(result)) {
        return reply.status(result.error === "FORBIDDEN" ? 403 : 404).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /tasks/:taskId/attachments
  //   multipart/form-data with a single `file` field — used by the web UI.
  fastify.post<{ Params: { taskId: string } }>(
    "/tasks/:taskId/attachments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const part = await request.file();
      if (!part) return reply.status(400).send(error("BAD_REQUEST", "No file uploaded"));
      const bytes = await part.toBuffer();
      const result = await uploadFromBuffer(
        fastify.prisma,
        request.user.id,
        { kind: "task", taskId: request.params.taskId },
        { name: part.filename, bytes, mimeHint: part.mimetype, publicBaseUrl: publicBaseUrlOf(request) },
      );
      if (isServiceError(result)) {
        const status =
          result.error === "NOT_FOUND" ? 404
          : result.error === "FORBIDDEN" ? 403
          : result.error === "FILE_UPLOAD_NOT_CONFIGURED" ? 412
          : result.error === "FILE_TOO_LARGE" || result.error === "EXTENSION_NOT_ALLOWED" || result.error === "CONTENT_MISMATCH" ? 413
          : result.error === "VIRUS_DETECTED" ? 422
          // Spec 078 T166 — the storage gate: 403 with the reason + upgrade
          // details (the T165 plan-refusal convention).
          : result.error === "PLAN_LIMIT_EXCEEDED" ? 403
          : 500;
        const details = (result as { details?: unknown }).details;
        return reply.status(status).send(error(result.error, result.message, details));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // POST /tasks/:taskId/attachments/from-url
  //   { sourceUrl, name? } — used by MCP tools that don't have file bytes.
  fastify.post<{
    Params: { taskId: string };
    Body: { sourceUrl?: string; name?: string };
  }>("/tasks/:taskId/attachments/from-url", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const sourceUrl = request.body?.sourceUrl;
    if (!sourceUrl) return reply.status(400).send(error("BAD_REQUEST", "sourceUrl is required"));
    const result = await uploadFromUrl(
      fastify.prisma,
      request.user.id,
      { kind: "task", taskId: request.params.taskId },
      { sourceUrl, publicBaseUrl: publicBaseUrlOf(request), ...(request.body.name ? { name: request.body.name } : {}) },
    );
    if (isServiceError(result)) {
      return reply.status(uploadStatus(result.error)).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // POST /comments/:commentId/attachments — multipart
  fastify.post<{ Params: { commentId: string } }>(
    "/comments/:commentId/attachments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const part = await request.file();
      if (!part) return reply.status(400).send(error("BAD_REQUEST", "No file uploaded"));
      const bytes = await part.toBuffer();
      const result = await uploadFromBuffer(
        fastify.prisma,
        request.user.id,
        { kind: "comment", commentId: request.params.commentId },
        { name: part.filename, bytes, mimeHint: part.mimetype, publicBaseUrl: publicBaseUrlOf(request) },
      );
      if (isServiceError(result)) {
        return reply.status(uploadStatus(result.error)).send(error(result.error, result.message, (result as { details?: unknown }).details));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // POST /comments/:commentId/attachments/from-url
  fastify.post<{
    Params: { commentId: string };
    Body: { sourceUrl?: string; name?: string };
  }>("/comments/:commentId/attachments/from-url", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const sourceUrl = request.body?.sourceUrl;
    if (!sourceUrl) return reply.status(400).send(error("BAD_REQUEST", "sourceUrl is required"));
    const result = await uploadFromUrl(
      fastify.prisma,
      request.user.id,
      { kind: "comment", commentId: request.params.commentId },
      { sourceUrl, publicBaseUrl: publicBaseUrlOf(request), ...(request.body.name ? { name: request.body.name } : {}) },
    );
    if (isServiceError(result)) {
      return reply.status(uploadStatus(result.error)).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // POST /workspaces/:workspaceId/uploads — multipart
  //   Free-standing upload with no task/comment parent. Backs the media field
  //   on space posts (and any other attachment cell in a data table): the
  //   caller stores the returned {id, url, name, sizeBytes} in the cell value.
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/uploads",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const part = await request.file();
      if (!part) return reply.status(400).send(error("BAD_REQUEST", "No file uploaded"));
      const bytes = await part.toBuffer();
      const result = await uploadFromBuffer(
        fastify.prisma,
        request.user.id,
        { kind: "workspace", workspaceId: request.params.workspaceId },
        { name: part.filename, bytes, mimeHint: part.mimetype, publicBaseUrl: publicBaseUrlOf(request) },
      );
      if (isServiceError(result)) {
        const status =
          result.error === "FORBIDDEN" ? 403
          : result.error === "FILE_UPLOAD_NOT_CONFIGURED" ? 412
          : result.error === "FILE_TOO_LARGE" || result.error === "EXTENSION_NOT_ALLOWED" || result.error === "CONTENT_MISMATCH" ? 413
          : result.error === "VIRUS_DETECTED" ? 422
          : result.error === "PLAN_LIMIT_EXCEEDED" ? 403
          : 500;
        const details = (result as { details?: unknown }).details;
        return reply.status(status).send(error(result.error, result.message, details));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /attachments/:attachmentId
  fastify.delete<{ Params: { attachmentId: string } }>(
    "/attachments/:attachmentId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await deleteAttachment(fastify.prisma, request.user.id, request.params.attachmentId);
      if (isServiceError(result)) {
        return reply.status(result.error === "FORBIDDEN" ? 403 : 404).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
