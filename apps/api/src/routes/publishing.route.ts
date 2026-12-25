import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { workspaceGuard, resolvePublicDomain } from "../lib/workspace-guard.js";
import { clientAddress } from "../lib/client-address.js";
import { publicReaderAddress } from "../services/page/page-publish.service.js";
import * as publishService from "../services/page/page-publish.service.js";
import { emitAboutPage } from "../services/page/page-live.js";
import * as domainService from "../services/page/page-domain.service.js";
import { emitEvent } from "../services/outbound-events/event-bus.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "VALIDATION") return 400;
  return 400;
}

// The anonymous reader's own status mapping (spec 078 T069). The management
// routes keep `statusFor` — these codes are produced only by the public path.
function publicStatusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "GONE") return 410;
  if (code === "PASSWORD_REQUIRED" || code === "INVALID_PASSWORD") return 401;
  if (code === "RATE_LIMITED") return 429;
  if (code === "VALIDATION") return 400;
  return 400;
}

// Sends the public reader's response: errors map through publicStatusFor
// (RATE_LIMITED adds Retry-After from the service's details), success strips
// the service-level `hasPassword` bookkeeping and sets the public headers —
// X-Robots-Tag: noindex when denyIndexing, Cache-Control: no-store when the
// page has a password.
function sendPublicPage(
  reply: FastifyReply,
  result: publishService.DetailedPublicPageResult,
): FastifyReply {
  if (isServiceError(result)) {
    if (result.error === "RATE_LIMITED") {
      const details = (result as { details?: unknown }).details;
      const retry =
        typeof details === "object" && details !== null
          ? (details as { retryAfterSeconds?: unknown }).retryAfterSeconds
          : undefined;
      if (typeof retry === "number" && retry > 0) {
        reply.header("Retry-After", String(Math.ceil(retry)));
      }
    }
    return reply.status(publicStatusFor(result.error)).send(error(result.error, result.message));
  }
  const { hasPassword, ...page } = result.data;
  if (page.denyIndexing) reply.header("X-Robots-Tag", "noindex");
  if (hasPassword) reply.header("Cache-Control", "no-store");
  return reply.send(success(page));
}

const PublicPagePasswordSchema = z.object({
  password: z.string().min(1).max(200),
});

export default async function publishingRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // Publishing was sign-in-only: an authenticated stranger could publish any
  // workspace's page, rewrite or remove another workspace's publish config,
  // and register/verify/delete its custom domains. The owning workspace comes
  // from the URL (`:workspaceId`) or the resource — a domain resolves
  // directly; the `/published-pages/:id` param may be the PublishedPage ROW
  // id (what the web app sends) or the Page id (what assistant tools send),
  // so it uses the publish service's combined resolver — never the body.
  //
  // Rights are §2a "Publishing, domains, guest portals": reads stay on the
  // active-member floor, every write needs `access_settings` (the built-in
  // Member/Guest roles do not hold it). GET /public/:workspaceSlug/:pageSlug
  // is the route's own named protection (public class, password-checked in the
  // service) — listed in `except`, untouched.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { id: publishService.resolvePublishedPageOrPage, domainId: resolvePublicDomain },
      opens: publishService.publicationInUrlOpens,
      rights: {
        "POST /workspaces/:workspaceId/publish": { capability: "access_settings" },
        "PATCH /published-pages/:id": { capability: "access_settings" },
        "DELETE /published-pages/:id": { capability: "access_settings" },
        "POST /workspaces/:workspaceId/domains": { capability: "access_settings" },
        "POST /domains/:domainId/verify": { capability: "access_settings" },
        "DELETE /domains/:domainId": { capability: "access_settings" },
      },
      except: ["GET /public/:workspaceSlug/:pageSlug", "POST /public/:workspaceSlug/:pageSlug"],
    }),
  );

  // ─── Publish ──────────────────────────────────────────────

  // POST /workspaces/:workspaceId/publish
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/publish",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        pageId: string;
        slug?: string;
        mode?: string;
        password?: string;
        expiresAt?: string;
        seoTitle?: string;
        seoDescription?: string;
        socialImageUrl?: string;
        denyIndexing?: boolean;
        watermark?: boolean;
        customDomainId?: string;
      };
      const { pageId, ...input } = body;
      const result = await publishService.publishPage(
        fastify.prisma,
        pageId,
        request.user.id,
        request.params.workspaceId,
        input as Parameters<typeof publishService.publishPage>[4],
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      await emitAboutPage(fastify.prisma, pageId, "page:published");
      fireAndForget(emitEvent(fastify.prisma, request.params.workspaceId, "page.published", result.data), "publishing:page-published-event");
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /public/:workspaceSlug/:pageSlug — public, no auth (spec 078 T069).
  // The password NO LONGER travels in the query string: a protected page
  // answers 401 PASSWORD_REQUIRED on GET (whatever is in the query) so the
  // client knows to ask and POST the password instead.
  fastify.get<{ Params: { workspaceSlug: string; pageSlug: string } }>(
    "/public/:workspaceSlug/:pageSlug",
    async (request, reply) => {
      const result = await publishService.getPublishedPage(
        fastify.prisma,
        request.params.workspaceSlug,
        request.params.pageSlug,
      );
      return sendPublicPage(reply, result);
    },
  );

  // POST /public/:workspaceSlug/:pageSlug — public, no auth (spec 078 T069).
  // The body carries the page password (Zod: string, 1-200 chars) so it never
  // lands in logs or browser history. Wrong guesses are capped 10 / 10 min per
  // client address + page (429 + Retry-After; a correct password never
  // counts) inside the service, keyed via lib/client-address.
  fastify.post<{ Params: { workspaceSlug: string; pageSlug: string } }>(
    "/public/:workspaceSlug/:pageSlug",
    async (request, reply) => {
      const parsed = PublicPagePasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(error("VALIDATION", "Body must be {\"password\": string} (1-200 chars)"));
      }
      const result = await publishService.getPublishedPage(
        fastify.prisma,
        request.params.workspaceSlug,
        request.params.pageSlug,
        {
          password: parsed.data.password,
          attempt: {
            redis: fastify.redis,
            address: publicReaderAddress(request),
            log: request.log,
          },
        },
      );
      return sendPublicPage(reply, result);
    },
  );

  // PATCH /published-pages/:id
  fastify.patch<{ Params: { id: string }; Querystring: Record<string, string | undefined> }>(
    "/published-pages/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // The workspace is the guarded one. A body `workspaceId` is accepted
      // only when it AGREES — a disagreeing id answers the standard 404 and
      // authorises nothing (R4).
      const workspaceId = request.guardedWorkspaceId;
      if (!workspaceId) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const body = request.body as { workspaceId?: string } & Record<string, unknown>;
      if (body.workspaceId && body.workspaceId !== workspaceId) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const { workspaceId: _claimedWs, ...input } = body;
      const result = await publishService.updatePublishConfig(
        fastify.prisma,
        request.params.id,
        workspaceId,
        input as Parameters<typeof publishService.updatePublishConfig>[3],
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // DELETE /published-pages/:id
  fastify.delete<{ Params: { id: string }; Querystring: Record<string, string | undefined> }>(
    "/published-pages/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const workspaceId = request.guardedWorkspaceId;
      if (!workspaceId) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const body = (request.body ?? undefined) as { workspaceId?: string } | undefined;
      const claimed = body?.workspaceId ?? (request.query as Record<string, string | undefined>)["workspaceId"];
      if (claimed && claimed !== workspaceId) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await publishService.unpublishPage(fastify.prisma, request.params.id, workspaceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/published-pages
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/published-pages",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await publishService.listPublishedPages(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Custom Domains ───────────────────────────────────────

  // POST /workspaces/:workspaceId/domains
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/domains",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { domain: string };
      const result = await domainService.addDomain(fastify.prisma, request.params.workspaceId, body.domain);
      if (isServiceError(result)) {
        // Spec 078 R25/T165 — the customDomains plan refusal answers 403
        // through the standard envelope, never the generic 400 mapping.
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // POST /domains/:domainId/verify — rate-limited per client address: a DNS
  // verify triggers resolver work, so one address gets 10 a minute
  // (spec 078 T168/review item 7e).
  fastify.post<{ Params: { domainId: string } }>(
    "/domains/:domainId/verify",
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 minute",
          keyGenerator: (request) => clientAddress(request),
        },
      },
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await domainService.verifyDomain(fastify.prisma, request.params.domainId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // DELETE /domains/:domainId
  fastify.delete<{ Params: { domainId: string } }>(
    "/domains/:domainId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { workspaceId: string } | undefined;
      const workspaceId = body?.workspaceId ?? "";
      const result = await domainService.removeDomain(fastify.prisma, request.params.domainId, workspaceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/domains
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/domains",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await domainService.listDomains(fastify.prisma, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
