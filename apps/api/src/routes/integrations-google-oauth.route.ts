import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { appUrl } from "../lib/public-urls.js";
import { isPlanError } from "../lib/service-result.js";
import {
  mayConnectGoogleSheets,
  startGoogleSheetsConnection,
  exchangeCodeForTokens,
  encryptCredentials,
  verifyState,
  revokeRefreshToken,
  saveGoogleSheetsIntegration,
  authorizeDisconnect,
} from "../services/google-sheets/oauth.service.js";
import { notConfigured } from "../lib/optional-services.js";
import { clearClientCache } from "../services/google-sheets/client.js";

function requireEnabled<T>(reply: T & { status: (n: number) => { send: (b: unknown) => unknown } }): boolean {
  const refusal = notConfigured("googleSheets", "Google Sheets");
  if (refusal) reply.status(409).send(refusal);
  return refusal === null;
}

export default async function integrationsGoogleOauthRoute(fastify: FastifyInstance) {
  // GET /integrations/google/oauth/start?workspaceId=...
  fastify.get<{ Querystring: { workspaceId?: string; direction?: string } }>(
    "/integrations/google/oauth/start",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!requireEnabled(reply)) return;
      const { workspaceId, direction } = request.query;
      if (!workspaceId) {
        return reply.status(400).send(error("VALIDATION", "workspaceId required"));
      }
      const result = await startGoogleSheetsConnection(fastify.prisma, {
        workspaceId,
        userId: request.user.id,
        direction: direction === "pull" || direction === "push" ? direction : undefined,
      });
      if ("error" in result) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 409;
        return reply.status(status).send(error(result.error, result.message, result.details));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /integrations/google/oauth/callback
  fastify.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    "/integrations/google/oauth/callback",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!requireEnabled(reply)) return;
      const { code, state, error: oauthError } = request.query;
      if (oauthError) {
        return reply.redirect(
          `${appUrl()}/integrations?googleError=${oauthError}`,
        );
      }
      if (!code || !state) {
        return reply.status(400).send(error("VALIDATION", "code and state required"));
      }
      let decoded;
      try {
        decoded = verifyState(state, request.user.id);
      } catch (e) {
        return reply.status(400).send(
          error("INVALID_STATE", e instanceof Error ? e.message : "State invalid"),
        );
      }
      // The state was signed up to ten minutes ago: the right may be gone since (spec 088).
      if (await mayConnectGoogleSheets(fastify.prisma, decoded.workspaceId, request.user.id)) {
        return reply.redirect(`${appUrl()}/integrations?googleError=FORBIDDEN`);
      }
      const tokens = await exchangeCodeForTokens(code);
      const encrypted = encryptCredentials(tokens);

      // Find a workspace slug for the redirect
      const workspace = await fastify.prisma.workspace.findUnique({
        where: { id: decoded.workspaceId },
        select: { slug: true },
      });

      // Upsert integration row
      const saveResult = await saveGoogleSheetsIntegration(
        fastify.prisma,
        decoded.workspaceId,
        request.user.id,
        encrypted,
      );
      if (isPlanError(saveResult)) {
        const appOrigin = appUrl();
        return reply.redirect(
          `${appOrigin}/integrations?googleError=PLAN_LIMIT_EXCEEDED&error=PLAN_LIMIT_EXCEEDED`,
        );
      }
      if ("data" in saveResult) {
        clearClientCache(saveResult.data.id);
      }

      const appOrigin = appUrl();
      const slug = workspace?.slug ?? "";
      return reply.redirect(
        `${appOrigin}/${slug}/integrations/google/oauth/callback?status=ok`,
      );
    },
  );

  // POST /integrations/google/oauth/disconnect
  fastify.post<{ Body: { workspaceId: string; integrationId: string } }>(
    "/integrations/google/oauth/disconnect",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!requireEnabled(reply)) return;
      const { workspaceId, integrationId } = request.body;
      // Review R3 (spec 078 T076, F4): the rule lives in the oauth service.
      // An active workspace admin disconnects; the creator disconnects ONLY
      // while also an active member of the live workspace (the old isCreator
      // branch that skipped the membership check is gone). No active
      // membership → the same NOT_FOUND as a missing integration.
      const decision = await authorizeDisconnect(fastify.prisma, {
        workspaceId,
        integrationId,
        userId: request.user.id,
      });
      if (!decision.ok) {
        if (decision.code === "NOT_FOUND") {
          return reply.status(404).send(error("NOT_FOUND", "Integration not found"));
        }
        return reply.status(403).send(error("FORBIDDEN", "Insufficient permissions"));
      }

      await revokeRefreshToken(fastify.prisma, integrationId);
      await fastify.prisma.integrationMapping.deleteMany({
        where: { integrationId },
      });
      await fastify.prisma.integration.delete({ where: { id: integrationId } });
      clearClientCache(integrationId);
      return reply.status(204).send();
    },
  );
}
