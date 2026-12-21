import type { FastifyInstance } from "fastify";
import { BLOCK_LOAD_ORDER } from "../services/page/block-order.js";
import { success, error } from "../lib/response.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { workspaceGuard, resolvePage } from "../lib/workspace-guard.js";
import { emitEvent } from "../services/outbound-events/event-bus.js";
import {
  CreatePageSchema,
  UpdatePageSchema,
  MovePageSchema,
  CreateBlockSchema,
  UpdateBlockSchema,
  ReorderBlocksSchema,
  BatchBlocksSchema,
  GrantPagePermissionSchema,
  CreatePageCommentSchema,
  PageSearchSchema,
  SaveDocumentSchema,
  BLOCK_ID_TAKEN,
  PAGE_LIVE_SESSION,
  PAGE_WRITE_PENDING,
  PAGE_VERSION_CONFLICT,
} from "@axon/shared-types";
import * as pageService from "../services/page/page.service.js";
import * as blockService from "../services/page/page-block.service.js";
import * as documentService from "../services/page/page-document.service.js";
import * as permService from "../services/page/page-permission.service.js";
import * as backlinkService from "../services/page/page-backlink.service.js";
import * as searchService from "../services/page/page-search.service.js";
import * as commentService from "../services/page/page-comment.service.js";
import * as embedService from "../services/page/page-embed.service.js";
import * as syncService from "../services/page/page-sync.service.js";
import * as buttonService from "../services/page/page-button.service.js";
import * as subscriptionService from "../services/page/page-subscription.service.js";
import * as formService from "../services/page/page-form.service.js";
import { socketIdFrom } from "../lib/socket-id.js";
import { requirePageFormat } from "../lib/page-format-guard.js";
import { publishPageUpdated } from "../services/workflow/page-events.js";

/**
 * The largest body of a route that writes one or a few blocks (spec 079, T076 C1): 1 MiB, against 5 MiB for the
 * whole page (`PUT /document`). Above it the request is answered 413 before it is read.
 */
const BLOCK_BODY_LIMIT = 1024 * 1024;

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === PAGE_VERSION_CONFLICT || code === PAGE_LIVE_SESSION || code === BLOCK_ID_TAKEN) return 409;
  // The write is on the page and will be stored; the client must not send it again (R-D15).
  if (code === PAGE_WRITE_PENDING) return 503;
  if (code === "VALIDATION") return 400;
  return 400;
}

export default async function pagesRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before EVERY route in this plugin (spec 078) ─────
  //
  // Authenticating the caller is not authorising the request. The plugin-level
  // workspaceGuard resolves the owning workspace from the URL ids, requires an
  // ACTIVE membership (outsiders and demo-session strangers get the same 404
  // as a missing id), and verifies that every secondary URL id (block,
  // permission row, comment, submission) belongs to the :pageId in the URL.
  // The page's own permission model (checkPageAccess in each handler) stays as
  // the fine-grained right on top — no capability rights are added here.
  //
  // Ids that arrive in the BODY or QUERY (reorder/batch block ids, sync
  // canonical ids, grant subjects, the move destination) are not visible to a
  // URL guard — the services this file calls scope those themselves.
  //
  // POST /pages/:pageId/restore is excepted: its target page is soft-deleted,
  // which the plain resolver would 404 for everyone. That route carries its
  // own guard with the AnyState resolver.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: {
        pageId: resolvePage,
        canonicalBlockId: syncService.resolveCanonicalBlock,
      },
      belongs: (prisma, _scope, params) =>
        params.pageId
          ? permService.subresourcesBelongToPage(prisma, params.pageId, {
              blockId: params.blockId,
              permissionId: params.permissionId,
              commentId: params.commentId,
              submissionId: params.submissionId,
            })
          : Promise.resolve(true),
      except: ["POST /pages/:pageId/restore"],
    }),
  );

  // ─── Pages CRUD ─────────────────────────────────────────────

  // GET /workspaces/:workspaceId/pages
  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string | undefined> }>(
    "/workspaces/:workspaceId/pages",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await pageService.listPages(fastify.prisma, request.params.workspaceId, request.user.id, {
        parentPageId: q["parentPageId"] === "null" ? null : q["parentPageId"],
        projectId: q["projectId"],
        status: q["status"],
        limit: q["limit"] ? Number(q["limit"]) : undefined,
        cursor: q["cursor"],
        includeChildren: q["includeChildren"] === "1" || q["includeChildren"] === "true",
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success({ items: result.data.items, nextCursor: result.data.nextCursor }));
    },
  );

  // POST /workspaces/:workspaceId/pages
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/pages",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreatePageSchema, { ...(request.body as object), workspaceId: request.params.workspaceId });
      const result = await pageService.createPage(fastify.prisma, { ...data, ownerId: request.user.id });
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(request.params.workspaceId, "page:created", { page: result.data });
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /pages/:pageId
  fastify.get<{ Params: { pageId: string } }>("/pages/:pageId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access to this page"));
    const result = await pageService.getPage(fastify.prisma, request.params.pageId, { viewerId: request.user.id });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // PATCH /pages/:pageId
  fastify.patch<{ Params: { pageId: string } }>("/pages/:pageId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const data = validate(UpdatePageSchema, request.body);
    const result = await pageService.updatePage(fastify.prisma, request.params.pageId, data, {
      redis: fastify.redis,
      actorId: request.user.id,
    });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId, changes: data });
    return reply.send(success(result.data));
  });

  // DELETE /pages/:pageId
  fastify.delete<{ Params: { pageId: string } }>("/pages/:pageId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const result = await pageService.deletePage(fastify.prisma, request.params.pageId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:deleted", { pageId: request.params.pageId });
    return reply.send(success(result.data));
  });

  // POST /pages/:pageId/move
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/move", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const data = validate(MovePageSchema, request.body);
    // The actor id turns on movePage's destination gate: the destination named
    // in the body must be a live page of the same workspace the caller can see.
    const result = await pageService.movePage(fastify.prisma, request.params.pageId, data, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    const page = result.data;
    fastify.socketService?.emitToWorkspace(page.workspaceId, "page:moved", { page });
    return reply.send(success(result.data));
  });

  // POST /pages/:pageId/duplicate
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/duplicate", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
    const result = await pageService.duplicatePage(fastify.prisma, request.params.pageId, request.user.id);
    if (isPlanError(result)) return sendPlanError(reply, result);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    fastify.socketService?.emitToWorkspace(result.data.workspaceId, "page:created", { page: result.data });
    return reply.status(201).send(success(result.data));
  });

  // POST /pages/:pageId/restore
  fastify.post<{ Params: { pageId: string } }>(
    "/pages/:pageId/restore",
    {
      // Excepted from the plugin-level guard (its target is soft-deleted, which
      // the plain page resolver 404s for everyone). This AnyState guard keeps
      // the active-membership floor; the handler's allowDeleted checkPageAccess
      // stays as the page-level right.
      preHandler: workspaceGuard({ resolvers: { pageId: permService.resolvePageAnyState } }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // checkPageAccess normally filters deletedAt:null; restore targets a deleted
      // page, so allowDeleted lets the membership check run against it.
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit", { allowDeleted: true });
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
      const result = await pageService.restorePage(fastify.prisma, request.params.pageId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(result.data.workspaceId, "page:restored", { page: result.data });
      return reply.send(success(result.data));
    },
  );

  // ─── Blocks ─────────────────────────────────────────────────

  // POST /pages/:pageId/blocks
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/blocks", { preHandler: requirePageFormat, bodyLimit: BLOCK_BODY_LIMIT }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const data = validate(CreateBlockSchema, request.body);
    const result = await blockService.insertBlock(fastify.prisma, {
      pageId: request.params.pageId,
      type: data.type,
      content: data.content,
      props: data.props,
      parentBlockId: data.parentBlockId,
      position: data.position,
      direction: data.direction,
      createdById: request.user.id,
    });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    // Recompute backlinks after block change
    fireAndForget(backlinkService.recomputeBacklinks(fastify.prisma, request.params.pageId), "pages:recompute-backlinks");
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId }, socketIdFrom(request));
    // M6 (spec 080, page.updated): the same write, debounced to one event per page per 5 minutes.
    if (page) await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: request.params.pageId, workspaceId: page.workspaceId }, request.user.id);
    return reply.status(201).send(success(result.data));
  });

  // PATCH /pages/:pageId/blocks/:blockId
  fastify.patch<{ Params: { pageId: string; blockId: string } }>(
    "/pages/:pageId/blocks/:blockId",
    { preHandler: requirePageFormat, bodyLimit: BLOCK_BODY_LIMIT },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
      const data = validate(UpdateBlockSchema, request.body);
      const result = await blockService.updateBlock(fastify.prisma, request.params.blockId, {
        ...data,
        updatedById: request.user.id,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fireAndForget(backlinkService.recomputeBacklinks(fastify.prisma, request.params.pageId), "pages:recompute-backlinks");
      const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
      if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId }, socketIdFrom(request));
    // M6 (spec 080, page.updated): the same write, debounced to one event per page per 5 minutes.
    if (page) await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: request.params.pageId, workspaceId: page.workspaceId }, request.user.id);
      return reply.send(success(result.data));
    },
  );

  // DELETE /pages/:pageId/blocks/:blockId
  fastify.delete<{ Params: { pageId: string; blockId: string } }>(
    "/pages/:pageId/blocks/:blockId",
    { preHandler: requirePageFormat },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
      const result = await blockService.deleteBlock(fastify.prisma, request.params.blockId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fireAndForget(backlinkService.recomputeBacklinks(fastify.prisma, request.params.pageId), "pages:recompute-backlinks");
      const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
      if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId }, socketIdFrom(request));
    // M6 (spec 080, page.updated): the same write, debounced to one event per page per 5 minutes.
    if (page) await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: request.params.pageId, workspaceId: page.workspaceId }, request.user.id);
      return reply.send(success(result.data));
    },
  );

  // POST /pages/:pageId/blocks/reorder
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/blocks/reorder", { preHandler: requirePageFormat }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const data = validate(ReorderBlocksSchema, request.body);
    const result = await blockService.reorderBlocks(fastify.prisma, request.params.pageId, data.blocks, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId }, socketIdFrom(request));
    // M6 (spec 080, page.updated): the same write, debounced to one event per page per 5 minutes.
    if (page) await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: request.params.pageId, workspaceId: page.workspaceId }, request.user.id);
    return reply.send(success(result.data));
  });

  // POST /pages/:pageId/blocks/batch
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/blocks/batch", { preHandler: requirePageFormat, bodyLimit: BLOCK_BODY_LIMIT }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const data = validate(BatchBlocksSchema, request.body);
    const result = await blockService.batchMutate(fastify.prisma, request.params.pageId, data.operations, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    fireAndForget(backlinkService.recomputeBacklinks(fastify.prisma, request.params.pageId), "pages:recompute-backlinks");
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId }, socketIdFrom(request));
    // M6 (spec 080, page.updated): the same write, debounced to one event per page per 5 minutes.
    if (page) await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: request.params.pageId, workspaceId: page.workspaceId }, request.user.id);
    return reply.send(success(result.data));
  });

  // PUT /pages/:pageId/document — the editor's save when the live layer is off (spec 079, R-D14)
  fastify.put<{ Params: { pageId: string } }>("/pages/:pageId/document", { preHandler: requirePageFormat }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const data = validate(SaveDocumentSchema, request.body);
    const result = await documentService.saveDocument(fastify.prisma, request.params.pageId, data, request.user.id);
    if ("error" in result) return reply.status(statusFor(result.error)).send(error(result.error, result.message, result.details));
    fireAndForget(backlinkService.recomputeBacklinks(fastify.prisma, request.params.pageId), "pages:recompute-backlinks");
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId }, socketIdFrom(request));
    // M6 (spec 080, page.updated): the same write, debounced to one event per page per 5 minutes.
    if (page) await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: request.params.pageId, workspaceId: page.workspaceId }, request.user.id);
    return reply.send(success(result.data));
  });

  // ─── Permissions ────────────────────────────────────────────

  // GET /pages/:pageId/permissions
  fastify.get<{ Params: { pageId: string } }>("/pages/:pageId/permissions", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
    const result = await permService.listPermissions(fastify.prisma, request.params.pageId);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // POST /pages/:pageId/permissions
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/permissions", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "admin");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "Admin access required"));
    const data = validate(GrantPagePermissionSchema, request.body);
    const result = await permService.grantPermission(fastify.prisma, {
      pageId: request.params.pageId,
      subjectType: data.subjectType,
      subjectId: data.subjectId,
      level: data.level,
      grantedById: request.user.id,
    });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.status(201).send(success(result.data));
  });

  // DELETE /pages/:pageId/permissions/:permissionId
  fastify.delete<{ Params: { pageId: string; permissionId: string } }>(
    "/pages/:pageId/permissions/:permissionId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "admin");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "Admin access required"));
      const result = await permService.revokePermission(fastify.prisma, request.params.permissionId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Backlinks ──────────────────────────────────────────────

  // GET /pages/:pageId/backlinks
  fastify.get<{ Params: { pageId: string } }>("/pages/:pageId/backlinks", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
    const result = await backlinkService.listBacklinks(fastify.prisma, request.params.pageId);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // ─── Search ─────────────────────────────────────────────────

  // GET /workspaces/:workspaceId/pages/search
  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string | undefined> }>(
    "/workspaces/:workspaceId/pages/search",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const data = validate(PageSearchSchema, {
        query: q["query"] ?? "",
        status: q["status"],
        ownerId: q["ownerId"],
        projectId: q["projectId"],
        limit: q["limit"] ? Number(q["limit"]) : undefined,
      });
      const result = await searchService.searchPages(fastify.prisma, request.params.workspaceId, request.user.id, data);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Import / Export (placeholders) ─────────────────────────

  // POST /workspaces/:workspaceId/pages/import
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/pages/import",
    async (_request, reply) => {
      return reply.status(501).send(error("NOT_IMPLEMENTED", "Page import is not yet implemented"));
    },
  );

  // GET /pages/:pageId/export?format=markdown|html
  // Returns the page as a downloadable file. PDF is generated client-side
  // via window.print() so the server stays free of headless-browser deps.
  fastify.get<{
    Params: { pageId: string };
    Querystring: { format?: string };
  }>("/pages/:pageId/export", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const format = (request.query.format ?? "markdown").toLowerCase();
    if (format !== "markdown" && format !== "html") {
      return reply.status(400).send(error("BAD_REQUEST", "format must be 'markdown' or 'html'"));
    }
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));

    const page = await fastify.prisma.page.findFirst({
      where: { id: request.params.pageId, deletedAt: null },
      include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
    });
    if (!page) return reply.status(404).send(error("NOT_FOUND", "Page not found"));

    const { renderPageAsMarkdown, renderPageAsHtml } = await import("../services/page/page-render.service.js");
    const body = format === "markdown"
      ? renderPageAsMarkdown(page.title, page.blocks as never)
      : renderPageAsHtml(page.title, page.blocks as never);
    const safeName = (page.title ?? "page").replace(/[^a-z0-9-_]+/gi, "_") || "page";
    const ext = format === "markdown" ? "md" : "html";
    const mime = format === "markdown" ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8";
    reply.header("Content-Type", mime);
    reply.header("Content-Disposition", `attachment; filename="${safeName}.${ext}"`);
    return reply.send(body);
  });

  // ─── Comments ───────────────────────────────────────────────

  // GET /pages/:pageId/comments
  fastify.get<{ Params: { pageId: string } }>("/pages/:pageId/comments", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
    const result = await commentService.listComments(fastify.prisma, request.params.pageId);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // POST /pages/:pageId/comments
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/comments", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "comment");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No comment access"));
    const data = validate(CreatePageCommentSchema, request.body);
    const result = await commentService.addComment(fastify.prisma, {
      pageId: request.params.pageId,
      blockId: data.blockId,
      authorId: request.user.id,
      content: data.content,
      parentCommentId: data.parentCommentId,
    });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) {
      fastify.socketService?.emitToWorkspace(page.workspaceId, "page:comment_added", { pageId: request.params.pageId, comment: result.data });
      fireAndForget(emitEvent(fastify.prisma, page.workspaceId, "comment.added", { pageId: request.params.pageId, comment: result.data }), "pages:comment-added-event");
    }
    return reply.status(201).send(success(result.data));
  });

  // DELETE /pages/:pageId/comments/:commentId
  fastify.delete<{ Params: { pageId: string; commentId: string } }>(
    "/pages/:pageId/comments/:commentId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "comment");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No comment access"));
      const result = await commentService.deleteComment(fastify.prisma, request.params.commentId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Embeds ─────────────────────────────────────────────────

  // GET /pages/:pageId/embeds/:blockId/data
  fastify.get<{ Params: { pageId: string; blockId: string } }>(
    "/pages/:pageId/embeds/:blockId/data",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
      try {
        const data = await embedService.getEmbedData(fastify.prisma, request.params.pageId, request.params.blockId, request.user.id);
        return reply.send(success(data));
      } catch (err) {
        return reply.status(400).send(error("EMBED_ERROR", err instanceof Error ? err.message : "Failed to load embed"));
      }
    },
  );

  // ─── Synced Blocks ──────────────────────────────────────────

  // POST /pages/:pageId/blocks/sync
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/blocks/sync", { preHandler: requirePageFormat }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const body = request.body as { blockId: string };
    // The page id scopes the block lookup: a block id from another page or
    // workspace is answered like a missing block (spec 078).
    const result = await syncService.createSyncedBlock(fastify.prisma, body.blockId, request.params.pageId);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // POST /pages/:pageId/blocks/sync-ref
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/blocks/sync-ref", { preHandler: requirePageFormat }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
    const body = request.body as { canonicalBlockId: string };
    const result = await syncService.insertSyncRef(fastify.prisma, {
      hostPageId: request.params.pageId,
      canonicalBlockId: body.canonicalBlockId,
      userId: request.user.id,
    });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
    if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: request.params.pageId }, socketIdFrom(request));
    // M6 (spec 080, page.updated): the same write, debounced to one event per page per 5 minutes.
    if (page) await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: request.params.pageId, workspaceId: page.workspaceId }, request.user.id);
    return reply.status(201).send(success(result.data));
  });

  // PATCH /synced-blocks/:canonicalBlockId
  fastify.patch<{ Params: { canonicalBlockId: string } }>(
    "/synced-blocks/:canonicalBlockId",
    { preHandler: requirePageFormat, bodyLimit: BLOCK_BODY_LIMIT },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const canonical = await fastify.prisma.pageBlock.findUnique({ where: { id: request.params.canonicalBlockId }, select: { pageId: true } });
      if (!canonical) return reply.status(404).send(error("NOT_FOUND", "Block not found"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, canonical.pageId, request.user.id, "edit");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
      const body = request.body as { content: unknown; props?: Record<string, unknown> };
      const result = await syncService.updateCanonical(fastify.prisma, request.params.canonicalBlockId, body.content, body.props, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      // Broadcast to all host pages
      for (const hostPageId of result.data.hostPageIds) {
        const page = await fastify.prisma.page.findUnique({ where: { id: hostPageId }, select: { workspaceId: true } });
        if (page) {
          fastify.socketService?.emitToWorkspace(page.workspaceId, "page:updated", { pageId: hostPageId }, socketIdFrom(request));
          await publishPageUpdated(fastify.prisma, fastify.redis, { pageId: hostPageId, workspaceId: page.workspaceId }, request.user.id);
        }
      }
      return reply.send(success(result.data));
    },
  );

  // GET /synced-blocks/:canonicalBlockId/hosts
  fastify.get<{ Params: { canonicalBlockId: string } }>(
    "/synced-blocks/:canonicalBlockId/hosts",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const canonical = await fastify.prisma.pageBlock.findUnique({ where: { id: request.params.canonicalBlockId }, select: { pageId: true } });
      if (!canonical) return reply.status(404).send(error("NOT_FOUND", "Block not found"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, canonical.pageId, request.user.id, "view");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
      const result = await syncService.listHosts(fastify.prisma, request.params.canonicalBlockId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Button Actions ─────────────────────────────────────────

  // POST /pages/:pageId/blocks/:blockId/execute
  fastify.post<{ Params: { pageId: string; blockId: string } }>(
    "/pages/:pageId/blocks/:blockId/execute",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "edit");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No edit access"));
      try {
        const results = await buttonService.executeActions(fastify.prisma, request.params.blockId, request.user.id);
        return reply.send(success(results));
      } catch (err) {
        // An action aimed at a record the caller must not reach (outside the
        // button's workspace, or the caller is not an active member there) is
        // answered with the standard 404 — no existence oracle (spec 078).
        if (err instanceof buttonService.RecordAccessDeniedError) {
          return reply.status(404).send(error("NOT_FOUND", "Not found"));
        }
        return reply.status(400).send(error("BUTTON_ERROR", err instanceof Error ? err.message : "Failed to execute actions"));
      }
    },
  );

  // ─── Subscriptions ──────────────────────────────────────────

  // POST /pages/:pageId/subscribe
  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/subscribe", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
    if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
    const result = await subscriptionService.toggleSubscription(fastify.prisma, request.params.pageId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // GET /pages/:pageId/subscribe
  fastify.get<{ Params: { pageId: string } }>("/pages/:pageId/subscribe", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await subscriptionService.isSubscribed(fastify.prisma, request.params.pageId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // ─── Comment Resolution ─────────────────────────────────────

  // POST /pages/:pageId/comments/:commentId/resolve
  fastify.post<{ Params: { pageId: string; commentId: string } }>(
    "/pages/:pageId/comments/:commentId/resolve",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "comment");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No comment access"));
      const comment = await fastify.prisma.pageComment.findFirst({
        where: { id: request.params.commentId, pageId: request.params.pageId, deletedAt: null },
      });
      if (!comment) return reply.status(404).send(error("NOT_FOUND", "Comment not found"));
      const updated = await fastify.prisma.pageComment.update({
        where: { id: request.params.commentId },
        data: { resolved: true, resolvedById: request.user.id, resolvedAt: new Date() },
      });
      const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
      if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:comment_resolved", { pageId: request.params.pageId, commentId: request.params.commentId });
      return reply.send(success({ commentId: updated.id, resolved: true }));
    },
  );

  // POST /pages/:pageId/comments/:commentId/unresolve
  fastify.post<{ Params: { pageId: string; commentId: string } }>(
    "/pages/:pageId/comments/:commentId/unresolve",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "comment");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No comment access"));
      const comment = await fastify.prisma.pageComment.findFirst({
        where: { id: request.params.commentId, pageId: request.params.pageId, deletedAt: null },
      });
      if (!comment) return reply.status(404).send(error("NOT_FOUND", "Comment not found"));
      const updated = await fastify.prisma.pageComment.update({
        where: { id: request.params.commentId },
        data: { resolved: false, resolvedById: null, resolvedAt: null },
      });
      const page = await fastify.prisma.page.findUnique({ where: { id: request.params.pageId }, select: { workspaceId: true } });
      if (page) fastify.socketService?.emitToWorkspace(page.workspaceId, "page:comment_unresolved", { pageId: request.params.pageId, commentId: request.params.commentId });
      return reply.send(success({ commentId: updated.id, resolved: false }));
    },
  );

  // ─── Forms ──────────────────────────────────────────────────

  fastify.post<{ Params: { pageId: string; blockId: string } }>(
    "/pages/:pageId/blocks/:blockId/submit",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // Gated to workspace members (any level that can see the page). This is the
      // authenticated submit route; a public/unauthenticated form path, if added,
      // is a separate surface.
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
      const body = request.body as { values: Record<string, unknown> };
      const result = await formService.submitForm(fastify.prisma, request.params.pageId, request.params.blockId, request.user.id, body.values);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { pageId: string; blockId: string }; Querystring: Record<string, string | undefined> }>(
    "/pages/:pageId/blocks/:blockId/submissions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const hasAccess = await permService.checkPageAccess(fastify.prisma, request.params.pageId, request.user.id, "view");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
      const q = request.query;
      const result = await formService.listSubmissions(fastify.prisma, request.params.pageId, request.params.blockId, q["limit"] ? Number(q["limit"]) : undefined, q["cursor"]);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // DELETE /pages/:pageId/blocks/:blockId/submissions/:submissionId
  fastify.delete<{ Params: { pageId: string; blockId: string; submissionId: string } }>(
    "/pages/:pageId/blocks/:blockId/submissions/:submissionId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { pageId, blockId, submissionId } = request.params;
      const hasAccess = await permService.checkPageAccess(fastify.prisma, pageId, request.user.id, "edit");
      if (!hasAccess) return reply.status(403).send(error("FORBIDDEN", "No access"));
      const result = await formService.deleteSubmission(fastify.prisma, pageId, blockId, submissionId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
