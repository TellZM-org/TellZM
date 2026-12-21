/**
 * Data export routes (spec 078 T130, contracts/api-changes.md).
 *
 *   POST /users/me/export               — start a personal export (self).
 *   POST /workspaces/:workspaceId/export — start a workspace export
 *                                          (active OWNER or ADMIN, enforced
 *                                          in the service).
 *   GET /exports/:jobId                 — status; when DONE, the download
 *                                         path. Requester-only.
 *   GET /exports/:jobId/download        — streams the archive. Requester-only.
 *
 * Exports are a person's data action: like DELETE /users/me, assistant /
 * demo / service tokens are refused (403) — a token must not walk a
 * workspace's contents. No business logic here; everything delegates to
 * data-export.service.ts.
 */
import type { FastifyInstance } from "fastify";
import { StartExportSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import {
  startUserExport,
  startWorkspaceExport,
  getExportJob,
  downloadArchive,
} from "../services/account/data-export.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "EXPORT_IN_PROGRESS") return 409;
  return 400;
}

export default async function exportsRoute(fastify: FastifyInstance) {
  fastify.post("/users/me/export", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (request.authKind !== "clerk") {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Sign in to the app to export your data; a token cannot do this."));
    }
    validate(StartExportSchema, request.body ?? {});
    const r = await startUserExport(fastify.prisma, request.user.id);
    if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
    return reply.send(success(r.data));
  });

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/export",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (request.authKind !== "clerk") {
        return reply
          .status(403)
          .send(error("FORBIDDEN", "Sign in to the app to export this workspace; a token cannot do this."));
      }
      validate(StartExportSchema, request.body ?? {});
      const r = await startWorkspaceExport(fastify.prisma, request.user.id, request.params.workspaceId);
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
      return reply.send(success(r.data));
    },
  );

  fastify.get<{ Params: { jobId: string } }>("/exports/:jobId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const r = await getExportJob(fastify.prisma, request.user.id, request.params.jobId);
    if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
    return reply.send(success(r.data));
  });

  fastify.get<{ Params: { jobId: string } }>("/exports/:jobId/download", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    // The archive is a copy of a whole workspace or profile: a signed-in
    // person only, as for starting the export.
    if (request.authKind !== "clerk") {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Sign in to the app to download an export; a token cannot do this."));
    }
    const r = await downloadArchive(fastify.prisma, request.user.id, request.params.jobId);
    if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
    reply.type("application/zip");
    reply.header("Content-Disposition", `attachment; filename="${r.fileName}"`);
    return reply.send(r.stream);
  });
}
