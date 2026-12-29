import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { workspaceGuard, resolveGuestPortal } from "../lib/workspace-guard.js";
import * as portalService from "../services/page/page-portal.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "VALIDATION") return 400;
  return 400;
}

export default async function portalRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // A guest portal resolves to its workspace (`resolveGuestPortal`); the
  // workspace-scoped routes fall back to the `:workspaceId` identity. Rights
  // are §2a "Publishing, domains, guest portals": reads stay on the
  // active-member floor, every write needs `access_settings`. A guest id in
  // the URL must belong to the portal in the URL (`belongs`) — otherwise a
  // member of portal B's workspace could revoke portal A's guest by id.
  // The page ids an invited guest gets are BODY data the guard cannot see —
  // inviteGuest verifies that they live in the portal's workspace and are open
  // to the person who invites (404 otherwise).
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { portalId: resolveGuestPortal },
      rights: {
        "POST /workspaces/:workspaceId/portals": { capability: "access_settings" },
        "PATCH /portals/:portalId": { capability: "access_settings" },
        "DELETE /portals/:portalId": { capability: "access_settings" },
        "GET /portals/:portalId/guests": { capability: "access_settings" },
        "POST /portals/:portalId/guests": { capability: "access_settings" },
        "DELETE /portals/:portalId/guests/:guestId": { capability: "access_settings" },
      },
      belongs: async (prisma, _scope, params) => {
        const guestId = params["guestId"];
        if (!guestId) return true;
        return portalService.guestBelongsToPortal(prisma, guestId, params["portalId"]);
      },
    }),
  );

  // ─── Portal CRUD ──────────────────────────────────────────

  // POST /workspaces/:workspaceId/portals
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/portals",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await portalService.createPortal(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        request.body as Parameters<typeof portalService.createPortal>[3],
      );
      if (isServiceError(result)) {
        // Spec 078 R25/T165 — the guestPortals plan refusal answers 403 via
        // the standard envelope, never the generic 400 mapping.
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      fastify.socketService?.emitToWorkspace(request.params.workspaceId, "portal:created", { portalId: result.data.id });
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/portals
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/portals",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await portalService.listPortals(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /portals/:portalId
  fastify.get<{ Params: { portalId: string } }>(
    "/portals/:portalId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await portalService.getPortal(fastify.prisma, request.params.portalId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // PATCH /portals/:portalId
  fastify.patch<{ Params: { portalId: string } }>(
    "/portals/:portalId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await portalService.updatePortal(fastify.prisma, request.params.portalId, request.user.id, request.body as Parameters<typeof portalService.updatePortal>[3]);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // DELETE /portals/:portalId
  fastify.delete<{ Params: { portalId: string } }>(
    "/portals/:portalId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await portalService.deletePortal(fastify.prisma, request.params.portalId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Guest Management ─────────────────────────────────────

  // POST /portals/:portalId/guests
  fastify.post<{ Params: { portalId: string } }>(
    "/portals/:portalId/guests",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { email: string; name?: string; pages: string[] };
      const result = await portalService.inviteGuest(fastify.prisma, request.params.portalId, request.user.id, body);
      if (isServiceError(result)) {
        // Same gate as createPortal (guestPortals plan capability).
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /portals/:portalId/guests/:guestId
  fastify.delete<{ Params: { portalId: string; guestId: string } }>(
    "/portals/:portalId/guests/:guestId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await portalService.revokeGuest(fastify.prisma, request.params.guestId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /portals/:portalId/guests
  fastify.get<{ Params: { portalId: string } }>(
    "/portals/:portalId/guests",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await portalService.listGuests(fastify.prisma, request.params.portalId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
