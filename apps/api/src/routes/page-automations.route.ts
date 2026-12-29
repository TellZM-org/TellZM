import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import type { CreatePageAutomationInput } from "@axon/shared-types";
import { pageInUrlOpens } from "../services/page/page-permission.service.js";
import { workspaceGuard, resolvePageAutomation, resolvePage } from "../lib/workspace-guard.js";
import * as automationService from "../services/page/page-automation.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "VALIDATION") return 400;
  return 400;
}

export default async function pageAutomationsRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // Every route resolves the page (or, when the URL carries an automationId,
  // the automation → its page) and requires an ACTIVE membership of the owning
  // workspace; writes are §2a "member other than guest" (minRole MEMBER), reads
  // stay on the active-member floor. The automationId resolver runs FIRST so a
  // caller pairing their own page with another workspace's automation resolves
  // the AUTOMATION's workspace and is refused as its stranger; the belongs
  // compare then pins the URL's pageId to the automation's real page.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { automationId: resolvePageAutomation, pageId: resolvePage },
      opens: pageInUrlOpens(),
      rights: {
        "POST /pages/:pageId/automations": { minRole: "MEMBER" },
        "PATCH /pages/:pageId/automations/:automationId": { minRole: "MEMBER" },
        "DELETE /pages/:pageId/automations/:automationId": { minRole: "MEMBER" },
      },
      belongs: async (_prisma, scope, params) => {
        const urlPageId = params["pageId"];
        if (scope.parentId === undefined || !urlPageId) return true;
        return scope.parentId === urlPageId;
      },
    }),
  );

  fastify.post<{ Params: { pageId: string } }>(
    "/pages/:pageId/automations",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await automationService.createAutomation(fastify.prisma, request.params.pageId, request.user.id, request.body as CreatePageAutomationInput);
      if (isServiceError(result)) {
        // Spec 078 R25/T165 — the pageAutomations plan refusal answers 403
        // through the standard envelope, never the generic 400 mapping.
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { pageId: string } }>(
    "/pages/:pageId/automations",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await automationService.listAutomations(fastify.prisma, request.params.pageId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { pageId: string; automationId: string } }>(
    "/pages/:pageId/automations/:automationId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await automationService.updateAutomation(fastify.prisma, request.params.automationId, request.user.id, request.body as Record<string, unknown>);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { pageId: string; automationId: string } }>(
    "/pages/:pageId/automations/:automationId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await automationService.deleteAutomation(fastify.prisma, request.params.automationId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { pageId: string; automationId: string }; Querystring: Record<string, string | undefined> }>(
    "/pages/:pageId/automations/:automationId/logs",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await automationService.getAutomationLogs(fastify.prisma, request.params.automationId, q["limit"] ? Number(q["limit"]) : undefined, q["cursor"]);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
