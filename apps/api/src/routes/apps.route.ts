import type { FastifyInstance, FastifyRequest } from "fastify";
import { success, error } from "../lib/response.js";
import { sendPlanError } from "../lib/service-result.js";
import * as appService from "../services/apps/app.service.js";
import * as componentService from "../services/apps/component.service.js";
import * as wireService from "../services/apps/wire.service.js";
import * as instanceService from "../services/apps/instance.service.js";
import * as templateService from "../services/apps/template.service.js";
import * as permissionOverrideService from "../services/apps/permission-override.service.js";
import { appReader } from "../services/apps/parts.js";
import { PLAN_LIMIT_EXCEEDED, type AppPermissionLevel } from "@axon/shared-types";
import type {
  AppInstanceStatus,
  AttachAppInstancePointerInput,
  CreateAppComponentInput,
  CreateAppInput,
  CreateAppInstanceInput,
  CreateWireInput,
  UpdateAppComponentInput,
  UpdateAppInput,
  UpdateAppInstanceInput,
  UpdateWireInput,
} from "@axon/shared-types";
import type { MemberRole } from "@prisma/client";

type CallerCtx = { userId: string; role: MemberRole };
type ResolveErr = { error: { code: string; message: string }; status: number };

async function resolveCaller(
  fastify: FastifyInstance,
  request: FastifyRequest,
  workspaceId: string,
): Promise<CallerCtx | ResolveErr> {
  if (!request.user) return { status: 401, error: { code: "UNAUTHORIZED", message: "Not authenticated" } };
  const member = await fastify.prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId: request.user.id },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member) {
    return { status: 404, error: { code: "NOT_FOUND", message: "Not found" } };
  }
  return { userId: request.user.id, role: member.role };
}

function getSocket(fastify: FastifyInstance) {
  return (fastify as unknown as { socketService?: import("../lib/socket-service.js").SocketService }).socketService ?? null;
}

function httpFor(code: string): number {
  switch (code) {
    case "UNAUTHORIZED": return 401;
    case "FORBIDDEN":
    case "GUEST_NOT_ALLOWED":
    case "SCOPE_TRANSITION_NOT_ALLOWED":
      return 403;
    case "NOT_FOUND": return 404;
    case "VALIDATION_ERROR":
    case "WIRE_CYCLE_DETECTED":
    case "BROKEN_PRIMITIVE_REFERENCE":
    case "PRIMARY_ACTION_CONFLICT":
    case "TEMPLATE_INCOMPATIBLE":
    case "INSTANCE_POINTER_INVALID":
      return 400;
    default: return 500;
  }
}

export default async function appsRoute(fastify: FastifyInstance) {
  // ─── App CRUD ─────────────────────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/apps",
    async (request, reply) => {
      const ctx = await resolveCaller(fastify, request, request.params.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const data = await appService.listApps(fastify.prisma, request.params.workspaceId, ctx);
      return reply.send(success(data));
    },
  );

  fastify.post<{ Params: { workspaceId: string }; Body: CreateAppInput }>(
    "/workspaces/:workspaceId/apps",
    async (request, reply) => {
      const ctx = await resolveCaller(fastify, request, request.params.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await appService.createApp(fastify.prisma, getSocket(fastify), request.params.workspaceId, request.body, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { appId: string } }>("/apps/:appId", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const result = await appService.getApp(fastify.prisma, request.params.appId, ctx);
    if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    // Bundle components + wires in the response — the App Builder always wants all three together
    const reader = await appReader(fastify.prisma, ctx.userId, app.workspaceId);
    const [components, wires] = await Promise.all([
      componentService.listComponents(fastify.prisma, request.params.appId, reader),
      wireService.listWires(fastify.prisma, request.params.appId, reader, result.data.canEdit),
    ]);
    return reply.send(success({ ...result.data, components, wires }));
  });

  fastify.patch<{ Params: { appId: string }; Body: UpdateAppInput }>("/apps/:appId", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const result = await appService.updateApp(fastify.prisma, getSocket(fastify), request.params.appId, request.body, ctx);
    if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    return reply.send(success(result.data));
  });

  // What deleting the app would delete with it, and what stays because the person may not delete it (spec 088).
  fastify.get<{ Params: { appId: string }; Querystring: { cascadePrimitives?: string } }>(
    "/apps/:appId/deletion-preview",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const cascade = request.query.cascadePrimitives ?? "none";
      if (cascade !== "none" && cascade !== "created-by-app" && cascade !== "all") {
        return reply.status(400).send(error("VALIDATION_ERROR", "cascadePrimitives must be 'none' | 'created-by-app' | 'all'"));
      }
      const result = await appService.appDeletionPreview(fastify.prisma, request.params.appId, { cascadePrimitives: cascade }, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { appId: string }; Querystring: { cascadePrimitives?: string } }>(
    "/apps/:appId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const cascade = (request.query.cascadePrimitives ?? "none") as "none" | "created-by-app" | "all";
      if (!["none", "created-by-app", "all"].includes(cascade)) {
        return reply.status(400).send(error("VALIDATION_ERROR", "cascadePrimitives must be 'none' | 'created-by-app' | 'all'"));
      }
      const result = await appService.deleteApp(fastify.prisma, getSocket(fastify), request.params.appId, { cascadePrimitives: cascade }, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { appId: string }; Body: { name?: string } }>(
    "/apps/:appId/duplicate",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await appService.duplicateApp(fastify.prisma, getSocket(fastify), request.params.appId, request.body?.name, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── Component CRUD ───────────────────────────────────────────────────

  fastify.post<{ Params: { appId: string }; Body: CreateAppComponentInput }>(
    "/apps/:appId/components",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await componentService.addComponent(fastify.prisma, getSocket(fastify), request.params.appId, request.body, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { appId: string; componentId: string }; Body: UpdateAppComponentInput }>(
    "/apps/:appId/components/:componentId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await componentService.updateComponent(
        fastify.prisma, getSocket(fastify), request.params.appId, request.params.componentId, request.body, ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { appId: string; componentId: string } }>(
    "/apps/:appId/components/:componentId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await componentService.deleteComponent(
        fastify.prisma, getSocket(fastify), request.params.appId, request.params.componentId, ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{
    Params: { appId: string };
    Body: { items: Array<{ id: string; sortOrder: number }> };
  }>("/apps/:appId/components:reorder", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    if (!request.body?.items || !Array.isArray(request.body.items)) {
      return reply.status(400).send(error("VALIDATION_ERROR", "items array required"));
    }
    const result = await componentService.reorderComponents(
      fastify.prisma, getSocket(fastify), request.params.appId, request.body.items, ctx,
    );
    if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    return reply.send(success(result.data));
  });

  // ─── Wire CRUD ────────────────────────────────────────────────────────

  fastify.post<{ Params: { appId: string }; Body: CreateWireInput }>(
    "/apps/:appId/wires",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await wireService.createWire(fastify.prisma, getSocket(fastify), request.params.appId, request.body, ctx);
      if (!result.ok) {
        const status = httpFor(result.error.code);
        // For cycle errors, include the cycle path in details
        const details = result.error.code === "WIRE_CYCLE_DETECTED" ? { cycle: result.error.cycle } : undefined;
        return reply.status(status).send(error(result.error.code, result.error.message, details));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { appId: string; wireId: string }; Body: UpdateWireInput }>(
    "/apps/:appId/wires/:wireId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await wireService.updateWire(
        fastify.prisma, getSocket(fastify), request.params.appId, request.params.wireId, request.body, ctx,
      );
      if (!result.ok) {
        const status = httpFor(result.error.code);
        const details = result.error.code === "WIRE_CYCLE_DETECTED" ? { cycle: result.error.cycle } : undefined;
        return reply.status(status).send(error(result.error.code, result.error.message, details));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { appId: string; wireId: string } }>(
    "/apps/:appId/wires/:wireId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await wireService.deleteWire(
        fastify.prisma, getSocket(fastify), request.params.appId, request.params.wireId, ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Instance CRUD ────────────────────────────────────────────────────

  fastify.get<{
    Params: { appId: string };
    Querystring: { status?: string; cursor?: string; limit?: string; search?: string };
  }>("/apps/:appId/instances", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const status = (request.query.status ?? "active") as AppInstanceStatus | "all";
    const limit = request.query.limit ? parseInt(request.query.limit, 10) : 25;
    const result = await instanceService.listInstances(fastify.prisma, request.params.appId, ctx, {
      status,
      cursor: request.query.cursor,
      limit,
      search: request.query.search,
    });
    if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    return reply.send(success(result.data));
  });

  fastify.get<{ Params: { appId: string; instanceId: string } }>(
    "/apps/:appId/instances/:instanceId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await instanceService.getInstanceWithPrimitives(
        fastify.prisma, request.params.appId, request.params.instanceId, ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { appId: string }; Body: CreateAppInstanceInput }>(
    "/apps/:appId/instances",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await instanceService.createInstanceManually(
        fastify.prisma, getSocket(fastify), request.params.appId, request.body, ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { appId: string; instanceId: string }; Body: UpdateAppInstanceInput }>(
    "/apps/:appId/instances/:instanceId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await instanceService.updateInstance(
        fastify.prisma, getSocket(fastify), request.params.appId, request.params.instanceId, request.body, ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { appId: string; instanceId: string }; Body: AttachAppInstancePointerInput }>(
    "/apps/:appId/instances/:instanceId/attach",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await instanceService.attachPointer(
        fastify.prisma, getSocket(fastify), request.params.appId, request.params.instanceId, request.body, ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{
    Params: { appId: string; instanceId: string };
    Querystring: { cascadePrimitives?: string };
  }>("/apps/:appId/instances/:instanceId", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const cascade = (request.query.cascadePrimitives ?? "none") as "none" | "all";
    if (!["none", "all"].includes(cascade)) {
      return reply.status(400).send(error("VALIDATION_ERROR", "cascadePrimitives must be 'none' | 'all'"));
    }
    const result = await instanceService.deleteInstance(
      fastify.prisma, getSocket(fastify), request.params.appId, request.params.instanceId, cascade, ctx,
    );
    if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    return reply.send(success(result.data));
  });

  fastify.get<{ Params: { appId: string; instanceId: string }; Querystring: { cascadePrimitives?: string } }>(
    "/apps/:appId/instances/:instanceId/deletion-preview",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const cascade = request.query.cascadePrimitives ?? "none";
      if (cascade !== "none" && cascade !== "all") {
        return reply.status(400).send(error("VALIDATION_ERROR", "cascadePrimitives must be 'none' | 'all'"));
      }
      const { appId, instanceId } = request.params;
      const result = await instanceService.instanceDeletionPreview(fastify.prisma, appId, instanceId, cascade, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Permissions overrides (US4) ─────────────────────────────────────

  fastify.get<{ Params: { appId: string } }>("/apps/:appId/permissions", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const seen = await appService.loadAppForEdit(fastify.prisma, request.params.appId, ctx);
    if (!seen.ok) return reply.status(httpFor(seen.error.code)).send(error(seen.error.code, seen.error.message));
    const data = await permissionOverrideService.listPermissions(
      fastify.prisma,
      { id: request.params.appId, workspaceId: app.workspaceId },
      ctx.userId,
    );
    return reply.send(success(data));
  });

  fastify.post<{
    Params: { appId: string };
    Body: { userId: string; level: AppPermissionLevel };
  }>("/apps/:appId/permissions", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const { userId: targetUserId, level } = request.body ?? ({} as { userId?: string; level?: AppPermissionLevel });
    if (!targetUserId || !level) {
      return reply.status(400).send(error("VALIDATION_ERROR", "userId and level are required"));
    }
    const result = await permissionOverrideService.grantPermission(
      fastify.prisma,
      getSocket(fastify),
      request.params.appId,
      targetUserId,
      level,
      ctx,
    );
    if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    return reply.status(201).send(success(result.data));
  });

  fastify.delete<{ Params: { appId: string; userId: string } }>(
    "/apps/:appId/permissions/:userId",
    async (request, reply) => {
      const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
      if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, app.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await permissionOverrideService.revokePermission(
        fastify.prisma,
        getSocket(fastify),
        request.params.appId,
        request.params.userId,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Templates (US3) ─────────────────────────────────────────────────

  fastify.get("/app-templates", async (_request, reply) => {
    const data = await templateService.listTemplates(fastify.prisma);
    return reply.send(success(data));
  });

  fastify.get<{ Params: { templateId: string } }>(
    "/app-templates/:templateId",
    async (request, reply) => {
      const result = await templateService.getTemplate(fastify.prisma, request.params.templateId);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{
    Params: { templateId: string };
    Body: { workspaceId: string; name?: string; color?: string };
  }>("/app-templates/:templateId/install", async (request, reply) => {
    const { workspaceId, name, color } = request.body ?? ({} as { workspaceId?: string; name?: string; color?: string });
    if (!workspaceId) {
      return reply.status(400).send(error("VALIDATION_ERROR", "workspaceId required in body"));
    }
    const ctx = await resolveCaller(fastify, request, workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const result = await templateService.installTemplate(
      fastify.prisma,
      getSocket(fastify),
      workspaceId,
      request.params.templateId,
      ctx,
      { name, color },
    );
    if (!result.ok) {
      if (result.error.code === PLAN_LIMIT_EXCEEDED) {
        return sendPlanError(reply, {
          error: result.error.code,
          message: result.error.message,
          details: result.error.details,
        });
      }
      return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    }
    return reply.status(201).send(success(result.data));
  });

  fastify.get<{
    Params: { appId: string };
    Querystring: { sourceEvent?: string; sourceComponentId?: string };
  }>("/apps/:appId/wires/dispatch-preview", async (request, reply) => {
    const app = await fastify.prisma.app.findUnique({ where: { id: request.params.appId }, select: { workspaceId: true } });
    if (!app) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, app.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const seen = await appService.loadAppForEdit(fastify.prisma, request.params.appId, ctx);
    if (!seen.ok) return reply.status(httpFor(seen.error.code)).send(error(seen.error.code, seen.error.message));
    if (!request.query.sourceEvent) {
      return reply.status(400).send(error("VALIDATION_ERROR", "sourceEvent query param required"));
    }
    const data = await wireService.previewDispatch(
      fastify.prisma,
      request.params.appId,
      request.query.sourceEvent,
      request.query.sourceComponentId,
    );
    return reply.send(success(data));
  });
}
