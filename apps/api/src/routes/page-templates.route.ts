import type { FastifyInstance } from "fastify";
import { createPageTemplateSchema, updatePageTemplateSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { pageInUrlOpens } from "../services/page/page-permission.service.js";
import { workspaceGuard, resolvePageTemplate, resolvePage } from "../lib/workspace-guard.js";
import * as templateService from "../services/page/page-template.service.js";
import * as versionService from "../services/page/page-template-version.service.js";
import * as instantiateService from "../services/page/page-instantiate.service.js";
import * as upgradeService from "../services/page/page-template-upgrade.service.js";
import * as galleryService from "../services/page/page-gallery.service.js";
import { requirePageFormat } from "../lib/page-format-guard.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "VALIDATION") return 400;
  if (code === "CONFLICT") return 409;
  return 400;
}

export default async function pageTemplatesRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // Template writes (§2a: member other than guest → minRole MEMBER) and the
  // page-scoped instance routes run behind the plugin-level guard: the
  // templateId resolver 404s a stranger exactly like a missing id, the pageId
  // resolver floors the instance routes on the page's workspace membership.
  //
  // `except` covers the routes the URL guard cannot serve:
  //   - reads on :templateId — a GLOBAL library template has no owning
  //     workspace, so resolvePageTemplate returns null and the guard would 404
  //     even a legitimate reader; these enforce assertTemplateReadable in the
  //     service instead (global template → any signed-in caller; workspace
  //     template → its active members).
  //   - POST /instantiate — the target workspace is the template's or the
  //     body's (never the URL), so its membership/role/parentPageId checks
  //     live in instantiateTemplate.
  //   - the id-less gallery routes — any signed-in caller; the gallery service
  //     already serves only public/published (never workspace-private) rows.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { templateId: resolvePageTemplate, pageId: resolvePage },
      opens: pageInUrlOpens(),
      rights: {
        "POST /workspaces/:workspaceId/page-templates": { minRole: "MEMBER" },
        "PATCH /page-templates/:templateId": { minRole: "MEMBER" },
        "DELETE /page-templates/:templateId": { minRole: "MEMBER" },
        "POST /page-templates/:templateId/versions": { minRole: "MEMBER" },
        "POST /pages/:pageId/template-instance/upgrade": { minRole: "MEMBER" },
        "POST /pages/:pageId/template-instance/dismiss": { minRole: "MEMBER" },
      },
      except: [
        "GET /page-templates/:templateId",
        "GET /page-templates/:templateId/versions",
        "GET /page-templates/:templateId/versions/:v1/diff/:v2",
        "POST /page-templates/:templateId/preview",
        "POST /page-templates/:templateId/instantiate",
        "GET /page-template-categories",
        "GET /gallery/page-templates",
      ],
    }),
  );

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/page-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(createPageTemplateSchema, request.body);
      const result = await templateService.createFromPage(fastify.prisma, body.sourcePageId, request.user.id, request.params.workspaceId, body);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string | undefined> }>(
    "/workspaces/:workspaceId/page-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await templateService.listTemplates(fastify.prisma, request.params.workspaceId, {
        category: q["category"],
        locale: q["locale"],
        search: q["search"],
        status: q["status"],
        cursor: q["cursor"],
        limit: q["limit"] ? Number(q["limit"]) : undefined,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { templateId: string } }>("/page-templates/:templateId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const access = await templateService.assertTemplateReadable(fastify.prisma, request.params.templateId, request.user.id);
    if (access) return reply.status(statusFor(access.error)).send(error(access.error, access.message));
    const result = await templateService.getTemplate(fastify.prisma, request.params.templateId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.patch<{ Params: { templateId: string } }>("/page-templates/:templateId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const input = validate(updatePageTemplateSchema, request.body);
    const result = await templateService.updateTemplate(fastify.prisma, request.params.templateId, request.user.id, input);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.delete<{ Params: { templateId: string } }>("/page-templates/:templateId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await templateService.deleteTemplate(fastify.prisma, request.params.templateId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { templateId: string } }>(
    "/page-templates/:templateId/versions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { blocks: unknown[]; variables: unknown[]; actions: unknown[]; conditions: unknown[]; changelog?: string };
      const result = await versionService.publishVersion(fastify.prisma, request.params.templateId, request.user.id, body);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { templateId: string }; Querystring: Record<string, string | undefined> }>(
    "/page-templates/:templateId/versions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const access = await templateService.assertTemplateReadable(fastify.prisma, request.params.templateId, request.user.id);
      if (access) return reply.status(statusFor(access.error)).send(error(access.error, access.message));
      const result = await versionService.listVersions(fastify.prisma, request.params.templateId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { templateId: string; v1: string; v2: string } }>(
    "/page-templates/:templateId/versions/:v1/diff/:v2",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { v1, v2 } = request.params;
      // diffVersions resolves the versions by their own ids, so the template
      // read floor AND the belongs-rule (both versions owned by the URL's
      // template) are enforced here — the guard's except skips this route.
      const access = await templateService.assertTemplateReadable(fastify.prisma, request.params.templateId, request.user.id);
      if (access) return reply.status(statusFor(access.error)).send(error(access.error, access.message));
      const versionsBelong = await versionService.assertVersionsBelongToTemplate(fastify.prisma, request.params.templateId, v1, v2);
      if (versionsBelong) return reply.status(statusFor(versionsBelong.error)).send(error(versionsBelong.error, versionsBelong.message));
      const result = await versionService.diffVersions(fastify.prisma, v1, v2);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { templateId: string } }>(
    "/page-templates/:templateId/instantiate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // Target workspace = the template's or the body's; instantiateTemplate
      // membership-checks that destination (and the body's parentPageId).
      const body = request.body as { variableValues: Record<string, unknown>; parentPageId?: string; projectId?: string; idempotencyKey?: string; workspaceId?: string };
      const result = await instantiateService.instantiateTemplate(fastify.prisma, request.params.templateId, request.user.id, body);
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.post<{ Params: { templateId: string } }>(
    "/page-templates/:templateId/preview",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const access = await templateService.assertTemplateReadable(fastify.prisma, request.params.templateId, request.user.id);
      if (access) return reply.status(statusFor(access.error)).send(error(access.error, access.message));
      const body = request.body as { variableValues: Record<string, unknown> };
      const result = await instantiateService.previewTemplate(fastify.prisma, request.params.templateId, body.variableValues);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { pageId: string } }>("/pages/:pageId/template-instance", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await upgradeService.checkUpgrade(fastify.prisma, request.params.pageId);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/template-instance/upgrade", { preHandler: requirePageFormat }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await upgradeService.applyUpgrade(fastify.prisma, request.params.pageId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { pageId: string } }>("/pages/:pageId/template-instance/dismiss", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await upgradeService.dismissUpgrade(fastify.prisma, request.params.pageId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.get("/page-template-categories", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await galleryService.listCategories(fastify.prisma);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.get<{ Querystring: Record<string, string | undefined> }>(
    "/gallery/page-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await galleryService.listGalleryTemplates(fastify.prisma, {
        category: q["category"],
        locale: q["locale"],
        search: q["search"],
        cursor: q["cursor"],
        limit: q["limit"] ? Number(q["limit"]) : undefined,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
