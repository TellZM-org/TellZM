import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard, resolveWiki, resolvePage } from "../lib/workspace-guard.js";
import * as wikiService from "../services/page/page-wiki.service.js";
import * as exportService from "../services/page/page-export.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "VALIDATION") return 400;
  return 400;
}

export default async function wikiRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // A wiki resolves to its workspace (`resolveWiki`); a page resolves for the
  // export route (whose `:workspaceId` must agree — the guard verifies that by
  // string compare); workspace-scoped routes fall back to the `:workspaceId`
  // identity. Rights are §2a "Wikis": reads stay on the active-member floor,
  // writes (incl. requesting an export) are member-other-than-guest.
  //
  // `belongs` pins the child `:pageId` to the parent wiki on the two
  // /wikis/:wikiId/pages/:pageId routes — the lookup itself lives in the wiki
  // service because the param carries two different row kinds (see there).
  //
  // GET /export-jobs/:jobId is `self` class (contract §1): only the user who
  // requested the job may read it, enforced inside getExportStatus.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { wikiId: resolveWiki, pageId: resolvePage },
      rights: {
        "POST /workspaces/:workspaceId/wikis": { minRole: "MEMBER" },
        "PATCH /wikis/:wikiId": { minRole: "MEMBER" },
        "DELETE /wikis/:wikiId": { minRole: "MEMBER" },
        "POST /wikis/:wikiId/pages": { minRole: "MEMBER" },
        "DELETE /wikis/:wikiId/pages/:pageId": { minRole: "MEMBER" },
        "POST /wikis/:wikiId/pages/:pageId/verify": { minRole: "MEMBER" },
        "POST /workspaces/:workspaceId/pages/:pageId/export": { minRole: "MEMBER" },
      },
      belongs: async (prisma, scope, params) => {
        const pageId = params["pageId"];
        if (!pageId || !params["wikiId"]) return true;
        return wikiService.wikiPageChildBelongsToWiki(prisma, params["wikiId"], scope.workspaceId, pageId);
      },
      opens: wikiService.wikiPageInUrlOpens,
      except: ["GET /export-jobs/:jobId"],
    }),
  );

  // ─── Wiki CRUD ────────────────────────────────────────────

  // POST /workspaces/:workspaceId/wikis
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/wikis",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await wikiService.createWiki(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        request.body as Parameters<typeof wikiService.createWiki>[3],
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(request.params.workspaceId, "wiki:created", { wikiId: result.data.id });
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/wikis
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/wikis",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await wikiService.listWikis(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /wikis/:wikiId
  fastify.get<{ Params: { wikiId: string } }>(
    "/wikis/:wikiId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await wikiService.getWiki(fastify.prisma, request.params.wikiId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // PATCH /wikis/:wikiId
  fastify.patch<{ Params: { wikiId: string } }>(
    "/wikis/:wikiId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await wikiService.updateWiki(fastify.prisma, request.params.wikiId, request.user.id, request.body as Parameters<typeof wikiService.updateWiki>[3]);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(result.data.workspaceId, "wiki:updated", { wikiId: request.params.wikiId });
      return reply.send(success(result.data));
    },
  );

  // DELETE /wikis/:wikiId
  fastify.delete<{ Params: { wikiId: string } }>(
    "/wikis/:wikiId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await wikiService.deleteWiki(fastify.prisma, request.params.wikiId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Wiki Pages ───────────────────────────────────────────

  // POST /wikis/:wikiId/pages
  fastify.post<{ Params: { wikiId: string } }>(
    "/wikis/:wikiId/pages",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as Parameters<typeof wikiService.addPage>[3];
      const result = await wikiService.addPage(fastify.prisma, request.params.wikiId, request.user.id, body);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /wikis/:wikiId/pages/:pageId
  fastify.delete<{ Params: { wikiId: string; pageId: string } }>(
    "/wikis/:wikiId/pages/:pageId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await wikiService.removePage(fastify.prisma, request.params.wikiId, request.params.pageId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /wikis/:wikiId/pages/:pageId/verify
  fastify.post<{ Params: { wikiId: string; pageId: string } }>(
    "/wikis/:wikiId/pages/:pageId/verify",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // verifyPage expects wikiPageId (the WikiPage row id), not the pageId
      // Use the composite wikiId+pageId to identify, but the service uses wikiPageId
      // For now pass pageId as the wikiPageId — the route semantics need the caller to pass the wikiPage id
      const result = await wikiService.verifyPage(fastify.prisma, request.params.pageId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /wikis/:wikiId/staleness
  fastify.get<{ Params: { wikiId: string } }>(
    "/wikis/:wikiId/staleness",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await wikiService.getStaleness(fastify.prisma, request.params.wikiId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Export ───────────────────────────────────────────────

  // POST /workspaces/:workspaceId/pages/:pageId/export — 410 NOT_AVAILABLE
  // (spec 078 T112, research R23): the page-export worker's format handlers
  // are stubs (fabricated URLs, no real files), so the asynchronous export is
  // not offered until it is real (contract api-changes.md §1). The plugin
  // guard still runs first (membership floor + page resolution). The
  // synchronous GET /pages/:pageId/export and GET /export-jobs/:jobId stay.
  fastify.post<{ Params: { workspaceId: string; pageId: string } }>(
    "/workspaces/:workspaceId/pages/:pageId/export",
    async (_request, reply) => {
      return reply.status(410).send(error("NOT_AVAILABLE", "Asynchronous page export is not available yet"));
    },
  );

  // GET /export-jobs/:jobId
  fastify.get<{ Params: { jobId: string } }>(
    "/export-jobs/:jobId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // Self class: the requester id scopes the lookup inside the service.
      const result = await exportService.getExportStatus(fastify.prisma, request.params.jobId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
