import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { pageInUrlOpens } from "../services/page/page-permission.service.js";
import { workspaceGuard, resolvePage } from "../lib/workspace-guard.js";
import * as analyticsService from "../services/page/page-analytics.service.js";
import * as pinService from "../services/page/page-pin.service.js";
import * as advancedSearchService from "../services/page/page-advanced-search.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "VALIDATION") return 400;
  return 400;
}

export default async function pageAnalyticsRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2) ──────────────
  //
  // Every page-scoped route floors on the page's workspace membership via the
  // pageId resolver (a stranger of the workspace answers the same 404 as a
  // missing page — this is also the sign-in check POST /pages/:pageId/views
  // never had); the workspace-scoped routes fall back to the URL's
  // :workspaceId. §2a names no right for analytics, views or pins, so there is
  // no capability/role step here. The three /users/me/* routes are self-class
  // in the manifest (the service scopes every query by the caller's own id) —
  // they are skipped by the guard and keep their own sign-in checks.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { pageId: resolvePage },
      opens: pageInUrlOpens(),
      except: [
        "GET /users/me/page-pins",
        "GET /users/me/recently-visited",
        "GET /users/me/pages-awaiting-review",
      ],
    }),
  );

  // ─── Page Views / Analytics ───────────────────────────────

  // POST /pages/:pageId/views — record a page view
  fastify.post<{ Params: { pageId: string } }>(
    "/pages/:pageId/views",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        workspaceId: string;
        isPublic?: boolean;
        referrer?: string;
        searchQuery?: string;
        duration?: number;
        scrollDepth?: number;
      };
      // The workspace comes from the URL (via the guard), never from the body
      // (§2 behaviour 5): a body workspaceId naming a different workspace is a
      // foreign destination and answers the guard's 404 without writing.
      const wsId = request.guardedWorkspaceId;
      if (!wsId || (body.workspaceId !== undefined && body.workspaceId !== wsId)) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await analyticsService.recordView(
        fastify.prisma,
        request.params.pageId,
        wsId,
        request.user?.id,
        body.isPublic ?? false,
        {
          referrer: body.referrer,
          searchQuery: body.searchQuery,
          duration: body.duration,
          scrollDepth: body.scrollDepth,
        },
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /pages/:pageId/analytics
  fastify.get<{ Params: { pageId: string }; Querystring: Record<string, string | undefined> }>(
    "/pages/:pageId/analytics",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const dateRange = q["from"] && q["to"]
        ? { from: new Date(q["from"]), to: new Date(q["to"]) }
        : undefined;
      const result = await analyticsService.getPageStats(fastify.prisma, request.params.pageId, dateRange);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/page-analytics
  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string | undefined> }>(
    "/workspaces/:workspaceId/page-analytics",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const dateRange = q["from"] && q["to"]
        ? { from: new Date(q["from"]), to: new Date(q["to"]) }
        : undefined;
      const result = await analyticsService.getWorkspaceStats(fastify.prisma, request.params.workspaceId, request.user.id, dateRange);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Pins ─────────────────────────────────────────────────

  // POST /pages/:pageId/pin
  fastify.post<{ Params: { pageId: string } }>(
    "/pages/:pageId/pin",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await pinService.pinPage(fastify.prisma, request.user.id, request.params.pageId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /pages/:pageId/pin
  fastify.delete<{ Params: { pageId: string } }>(
    "/pages/:pageId/pin",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await pinService.unpinPage(fastify.prisma, request.user.id, request.params.pageId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /users/me/page-pins
  fastify.get("/users/me/page-pins", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await pinService.listPins(fastify.prisma, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // ─── Recently Visited / My Pages / Shared ─────────────────

  // GET /users/me/recently-visited
  fastify.get("/users/me/recently-visited", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await pinService.getRecentlyVisited(fastify.prisma, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // GET /workspaces/:workspaceId/my-pages
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/my-pages",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await pinService.getMyPages(fastify.prisma, request.user.id, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/shared-pages
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/shared-pages",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await pinService.getSharedWithMe(fastify.prisma, request.user.id, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /users/me/pages-awaiting-review
  fastify.get("/users/me/pages-awaiting-review", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await pinService.getAwaitingReview(fastify.prisma, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // ─── Advanced Search ──────────────────────────────────────

  // POST /workspaces/:workspaceId/pages/search/advanced
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/pages/search/advanced",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await advancedSearchService.advancedSearch(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        request.body as Parameters<typeof advancedSearchService.advancedSearch>[3],
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
