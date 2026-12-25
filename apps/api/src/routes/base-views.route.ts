import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { BaseViewConfig, BaseViewType, SourceRef } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard, resolveBaseView } from "../lib/workspace-guard.js";
import * as viewService from "../services/base/base-view.service.js";
import { tableInUrlOpens } from "../services/base/table-access.js";

const SourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("custom"), id: z.string().min(1) }),
  z.object({
    kind: z.literal("system"),
    id: z.enum(["tasks", "projects", "routine_runs"]),
  }),
]);

const ViewTypeEnum = z.enum(["table", "kanban", "list", "calendar", "timeline", "form", "pivot"]);

const ConfigSchema = z.object({
  filter: z.object({ op: z.literal("and"), children: z.array(z.any()) }),
  sort: z.array(z.object({ fieldId: z.string(), direction: z.enum(["asc", "desc"]) })),
  groupBy: z.object({ fieldId: z.string() }).nullable(),
  visibleFieldIds: z.array(z.string()),
  typeConfig: z.any().optional(),
});

const CreateViewSchema = z.object({
  source: SourceSchema,
  name: z.string().min(1).max(80),
  type: ViewTypeEnum,
  config: ConfigSchema,
});

const UpdateViewSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  config: ConfigSchema.optional(),
  privacy: z.enum(["private", "workspace"]).optional(),
});

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "SOURCE_NOT_FOUND") return 404;
  if (code === "EXPIRED") return 410;
  return 400;
}

async function getUserRole(
  prisma: FastifyInstance["prisma"],
  workspaceId: string,
  userId: string,
): Promise<string> {
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true, workspace: { deletedAt: null } },
    select: { role: true },
  });
  return member?.role ?? "GUEST";
}

export default async function baseViewsRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before every member-class route in this plugin ───
  //
  // Authenticating the caller is not authorising the request (spec 078,
  // contracts/access-control.md §2): views are looked up by URL id, so without
  // this a signed-in stranger could read, edit, duplicate, publish and delete
  // another workspace's views — the publish list would expose every live
  // public form link (tokens) of a workspace the caller does not belong to.
  // One plugin-level preHandler resolves view → workspace (or the
  // :workspaceId param where no view is addressed), requires an ACTIVE
  // membership (404 to strangers — the same body as a missing id), then
  // checks the route's right from §2a: writes are member-or-above (guests
  // refused).
  //
  // `except` — the restore route resolves its view in AnyState (the plugin
  // resolver 404s soft-deleted rows, so a legitimate member could never reach
  // the route it exists for); it carries its own route-level guard below.
  //
  // DELETE carries no guard right: base-view.service.deleteView already
  // restricts deletion to the view's creator or a workspace admin, and
  // lowering that to a plain minRole would take the creator's own view away.
  //
  // A view's `source.id` (a body table id) is not visible here — createView
  // refuses a source table from another workspace.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { viewId: resolveBaseView },
      opens: tableInUrlOpens,
      rights: {
        "POST /workspaces/:workspaceId/base-views": { minRole: "MEMBER" },
        "PATCH /base-views/:viewId": { minRole: "MEMBER" },
        "POST /base-views/:viewId/duplicate": { minRole: "MEMBER" },
        "POST /base-views/:viewId/publish": { minRole: "MEMBER" },
        "POST /base-views/:viewId/unpublish": { minRole: "MEMBER" },
      },
      except: ["POST /base-views/:viewId/restore"],
    }),
  );

  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { sourceKind?: string; sourceId?: string };
  }>("/workspaces/:workspaceId/base-views", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await viewService.listViews(
      fastify.prisma,
      request.params.workspaceId,
      request.user.id,
      request.query,
    );
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.get<{ Params: { viewId: string } }>("/base-views/:viewId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await viewService.getView(fastify.prisma, request.params.viewId, request.user.id);
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/base-views",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateViewSchema, request.body);
      const result = await viewService.createView(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        source: data.source as SourceRef,
        name: data.name,
        type: data.type as BaseViewType,
        config: data.config as unknown as BaseViewConfig,
        createdById: request.user.id,
      });
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      // Private at creation — emit only to creator
      fastify.socketService?.emitToUser(request.user.id, "base:view_updated", {
        workspaceId: request.params.workspaceId,
        viewId: result.data.id,
      });
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { viewId: string } }>(
    "/base-views/:viewId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateViewSchema, request.body);
      const result = await viewService.updateView(
        fastify.prisma,
        request.params.viewId,
        request.user.id,
        {
          name: data.name,
          config: data.config as unknown as BaseViewConfig | undefined,
          privacy: data.privacy,
        },
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      if (result.data.privacy === "workspace") {
        fastify.socketService?.emitToWorkspace(result.data.workspaceId, "base:view_updated", {
          workspaceId: result.data.workspaceId,
          viewId: result.data.id,
        });
      } else {
        fastify.socketService?.emitToUser(result.data.createdById, "base:view_updated", {
          workspaceId: result.data.workspaceId,
          viewId: result.data.id,
        });
      }
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { viewId: string } }>(
    "/base-views/:viewId/duplicate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await viewService.duplicateView(fastify.prisma, request.params.viewId, request.user.id);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToUser(request.user.id, "base:view_updated", {
        workspaceId: result.data.workspaceId,
        viewId: result.data.id,
      });
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.delete<{ Params: { viewId: string } }>(
    "/base-views/:viewId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // Fetch the view to find its workspace, then look up role
      const existing = await fastify.prisma.baseView.findUnique({
        where: { id: request.params.viewId },
        select: { workspaceId: true },
      });
      if (!existing) return reply.status(404).send(error("NOT_FOUND", "View not found"));
      const role = await getUserRole(fastify.prisma, existing.workspaceId, request.user.id);
      const result = await viewService.deleteView(
        fastify.prisma,
        request.params.viewId,
        request.user.id,
        role,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      if (result.data.privacy === "workspace") {
        fastify.socketService?.emitToWorkspace(result.data.workspaceId, "base:view_deleted", {
          workspaceId: result.data.workspaceId,
          viewId: result.data.viewId,
          createdById: result.data.createdById,
        });
      } else {
        fastify.socketService?.emitToUser(result.data.createdById, "base:view_deleted", {
          workspaceId: result.data.workspaceId,
          viewId: result.data.viewId,
          createdById: result.data.createdById,
        });
      }
      return reply.status(204).send();
    },
  );

  // ─── 062: publishing a form view ───────────────────────────────────────

  // FR-002 — publishing is a deliberate act. `acknowledged` must be explicitly
  // true; the service refuses anything else rather than defaulting.
  fastify.post<{ Params: { viewId: string }; Body: { acknowledged?: boolean } }>(
    "/base-views/:viewId/publish",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await viewService.publishForm(
        fastify.prisma,
        request.params.viewId,
        request.user.id,
        request.body?.acknowledged === true,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const appUrl = process.env["APP_URL"] ?? "";
      return reply.send(
        success({ token: result.data.token, url: `${appUrl}/forms/views/${result.data.token}` }),
      );
    },
  );

  // FR-013 — unpublish. `tokenRotated` is returned so the UI can tell the
  // publisher the old link is permanently dead, not merely paused.
  fastify.post<{ Params: { viewId: string } }>(
    "/base-views/:viewId/unpublish",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await viewService.unpublishForm(
        fastify.prisma,
        request.params.viewId,
        request.user.id,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // FR-012 — every live public form in the workspace, so an administrator can
  // find and shut them off.
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/published-forms",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await viewService.listPublishedForms(
        fastify.prisma,
        request.params.workspaceId,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const appUrl = process.env["APP_URL"] ?? "";
      return reply.send(
        success(
          result.data.map(({ token, ...rest }) => ({
            ...rest,
            url: `${appUrl}/forms/views/${token}`,
          })),
        ),
      );
    },
  );

  fastify.post<{ Params: { viewId: string } }>(
    "/base-views/:viewId/restore",
    {
      // Route-level guard with the AnyState resolver — see the plugin guard's
      // `except` note. Restore is a write: member-or-above (§2a); the service
      // additionally restricts restore to the view's creator.
      preHandler: workspaceGuard({
        resolvers: { viewId: viewService.resolveBaseViewAnyState },
        opens: tableInUrlOpens,
        rights: { "POST /base-views/:viewId/restore": { minRole: "MEMBER" } },
      }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await viewService.restoreView(
        fastify.prisma,
        request.params.viewId,
        request.user.id,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
