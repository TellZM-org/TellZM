/**
 * Feature 057 — REST routes for diagrams.
 * Mirrors contracts/{whiteboards,scene,library,embeds,export}.md.
 */
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import * as wbService from "../services/diagram/whiteboard.service.js";
import { emitAboutBoard, placeOfBoard } from "../services/diagram/board-live.js";
import * as sceneService from "../services/diagram/scene.service.js";
import * as embedService from "../services/diagram/embed.service.js";
import * as permService from "../services/diagram/whiteboard-permissions.service.js";
import * as drawioService from "../services/diagram/drawio.service.js";
import * as transferService from "../services/diagram/ownership-transfer.service.js";
import { exportWhiteboardImage } from "../services/diagram/export.service.js";
import { PAGE_WRITE_PENDING } from "@axon/shared-types";
import type {
  AutoLayoutInput,
  AlignAxis,
  DistributeAxis,
  ZOrderOp,
  ExportWhiteboardInput,
  WhiteboardLibraryQuery,
} from "@axon/shared-types";
import { socketIdFrom } from "../lib/socket-id.js";
import type { WorkspaceEvent } from "../lib/socket-service.js";
import { requirePageFormat } from "../lib/page-format-guard.js";
import { boardPageIsOpen } from "../lib/whiteboard-permissions.js";
import { checkPageAccess } from "../services/page/page-permission.service.js";

export default async function diagramsRoute(fastify: FastifyInstance) {
  // ─── Whiteboard lifecycle ──────────────────────────────────────

  fastify.post<{
    Params: { pageId: string };
    Body: { title: string; kind?: "whiteboard" | "diagram"; blockPosition?: number; parentBlockId?: string | null };
  }>("/pages/:pageId/whiteboards", { preHandler: requirePageFormat }, async (request, reply) => {
    const ctx = await callerCtxFromPage(fastify, request, request.params.pageId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.createWhiteboardInPage(fastify.prisma, ctx, {
      pageId: request.params.pageId,
      title: request.body.title,
      kind: request.body.kind,
      blockPosition: request.body.blockPosition,
      parentBlockId: request.body.parentBlockId,
    });
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    const { id } = r.data.whiteboard;
    emitAboutBoard(getSocket(fastify), "whiteboard:created", await placeOf(fastify, id), {
      whiteboardId: id,
      workspaceId: ctx.workspaceId,
      location: "page" as const,
    });
    return reply.status(201).send(success(r.data));
  });

  fastify.post<{
    Params: { workspaceId: string };
    Body: { title: string; kind?: "whiteboard" | "diagram" };
  }>("/workspaces/:workspaceId/whiteboards-library", async (request, reply) => {
    const ctx = await callerCtxFromWorkspace(fastify, request, request.params.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.createWhiteboardInLibrary(
      fastify.prisma,
      ctx,
      request.body.title,
      request.body.kind ?? "whiteboard",
    );
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    emit(fastify, ctx.workspaceId, "whiteboard:created", {
      whiteboardId: r.data.whiteboard.id,
      workspaceId: ctx.workspaceId,
      location: "library" as const,
    });
    return reply.status(201).send(success(r.data));
  });

  // Convenience alias: POST /workspaces/:id/diagrams-library → kind=diagram
  fastify.post<{ Params: { workspaceId: string }; Body: { title: string } }>(
    "/workspaces/:workspaceId/diagrams-library",
    async (request, reply) => {
      const ctx = await callerCtxFromWorkspace(fastify, request, request.params.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await wbService.createWhiteboardInLibrary(fastify.prisma, ctx, request.body.title, "diagram");
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      emit(fastify, ctx.workspaceId, "whiteboard:created", {
        whiteboardId: r.data.whiteboard.id,
        workspaceId: ctx.workspaceId,
        location: "library" as const,
      });
      return reply.status(201).send(success(r.data));
    },
  );

  // GET /workspaces/:id/diagrams-library — pre-filtered list
  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string | undefined> }>(
    "/workspaces/:workspaceId/diagrams-library",
    async (request, reply) => {
      const ctx = await callerCtxFromWorkspace(fastify, request, request.params.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await wbService.listLibraryWhiteboards(fastify.prisma, ctx, {
        ...(request.query as Record<string, string | undefined>),
        kind: "diagram",
      } as Parameters<typeof wbService.listLibraryWhiteboards>[2]);
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.send(success({ items: r.data.items, nextCursor: r.data.nextCursor }));
    },
  );

  fastify.get<{ Params: { whiteboardId: string } }>("/whiteboards/:whiteboardId", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.getWhiteboard(fastify.prisma, ctx, request.params.whiteboardId);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  fastify.put<{ Params: { whiteboardId: string }; Body: { svg: string } }>(
    "/whiteboards/:whiteboardId/thumbnail",
    async (request, reply) => {
      const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await wbService.updateWhiteboardThumbnail(fastify.prisma, ctx, request.params.whiteboardId, request.body.svg);
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.send(success(r.data));
    },
  );

  fastify.patch<{ Params: { whiteboardId: string }; Body: { title: string } }>(
    "/whiteboards/:whiteboardId",
    async (request, reply) => {
      const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await wbService.updateWhiteboardTitle(fastify.prisma, ctx, request.params.whiteboardId, request.body.title);
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      emitAboutBoard(getSocket(fastify), "whiteboard:updated", await placeOf(fastify, r.data.id), {
        whiteboardId: r.data.id,
        deltaType: "title" as const,
      });
      return reply.send(success(r.data));
    },
  );

  fastify.delete<{ Params: { whiteboardId: string } }>("/whiteboards/:whiteboardId", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.softDeleteWhiteboard(fastify.prisma, ctx, request.params.whiteboardId);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    const { id: whiteboardId, deletedAt } = r.data;
    emitAboutBoard(getSocket(fastify), "whiteboard:deleted", await placeOf(fastify, whiteboardId), { whiteboardId, deletedAt });
    return reply.send(success(r.data));
  });

  fastify.patch<{ Params: { whiteboardId: string }; Body: { folderId: string | null } }>(
    "/whiteboards/:whiteboardId/folder",
    async (request, reply) => {
      const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await wbService.moveWhiteboardToFolder(
        fastify.prisma,
        ctx,
        request.params.whiteboardId,
        request.body.folderId ?? null,
      );
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      emit(fastify, ctx.workspaceId, "whiteboard:updated", {
        whiteboardId: r.data.id,
        deltaType: "folder" as const,
      });
      return reply.send(success(r.data));
    },
  );

  fastify.post<{ Params: { whiteboardId: string } }>("/whiteboards/:whiteboardId/restore", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId, { allowDeleted: true });
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.restoreWhiteboard(fastify.prisma, ctx, request.params.whiteboardId);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    emitAboutBoard(getSocket(fastify), "whiteboard:restored", await placeOf(fastify, r.data.id), { whiteboardId: r.data.id });
    return reply.send(success(r.data));
  });

  fastify.post<{ Params: { whiteboardId: string } }>("/whiteboards/:whiteboardId/promote", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    // Told where the board was: the others never knew of it.
    const before = await placeOf(fastify, request.params.whiteboardId);
    const r = await wbService.promoteWhiteboardToLibrary(fastify.prisma, ctx, request.params.whiteboardId);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    emitAboutBoard(getSocket(fastify), "whiteboard:promoted_to_library", before, { whiteboardId: r.data.whiteboard.id });
    return reply.send(success(r.data));
  });

  fastify.post<{
    Params: { whiteboardId: string };
    Body: { pageId: string; blockPosition?: number; parentBlockId?: string | null };
  }>("/whiteboards/:whiteboardId/move-to-page", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.moveWhiteboardToPage(fastify.prisma, ctx, request.params.whiteboardId, request.body);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    const { id } = r.data.whiteboard;
    emitAboutBoard(getSocket(fastify), "whiteboard:moved_to_page", await placeOf(fastify, id), { whiteboardId: id });
    return reply.send(success(r.data));
  });

  fastify.get<{ Params: { whiteboardId: string } }>("/whiteboards/:whiteboardId/embeds", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.listEmbedsForWhiteboard(fastify.prisma, ctx, request.params.whiteboardId);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  fastify.get<{ Params: { pageId: string } }>("/pages/:pageId/whiteboards", async (request, reply) => {
    const ctx = await callerCtxFromPage(fastify, request, request.params.pageId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await wbService.listPageWhiteboards(fastify.prisma, ctx, request.params.pageId);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  fastify.get<{ Params: { workspaceId: string }; Querystring: WhiteboardLibraryQuery }>(
    "/workspaces/:workspaceId/whiteboards-library",
    async (request, reply) => {
      const ctx = await callerCtxFromWorkspace(fastify, request, request.params.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await wbService.listLibraryWhiteboards(fastify.prisma, ctx, request.query);
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.send(success({ items: r.data.items, nextCursor: r.data.nextCursor }));
    },
  );

  // ─── Library permissions ──────────────────────────────────────

  fastify.get<{ Params: { whiteboardId: string } }>("/whiteboards/:whiteboardId/permissions", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await permService.listPermissions(fastify.prisma, ctx, request.params.whiteboardId);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  fastify.post<{
    Params: { whiteboardId: string };
    Body: { subjectType: string; subjectId: string; level: string };
  }>("/whiteboards/:whiteboardId/permissions", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await permService.grantPermission(fastify.prisma, ctx, request.params.whiteboardId, request.body);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    emit(fastify, ctx.workspaceId, "whiteboard:permissions_changed", { whiteboardId: request.params.whiteboardId });
    return reply.status(201).send(success(r.data));
  });

  fastify.delete<{ Params: { whiteboardId: string; permissionId: string } }>(
    "/whiteboards/:whiteboardId/permissions/:permissionId",
    async (request, reply) => {
      const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.whiteboardId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await permService.revokePermission(fastify.prisma, ctx, request.params.whiteboardId, request.params.permissionId);
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      emit(fastify, ctx.workspaceId, "whiteboard:permissions_changed", { whiteboardId: request.params.whiteboardId });
      return reply.send(success(r.data));
    },
  );

  // ─── Scene mutations ──────────────────────────────────────────

  fastify.post<{ Params: { id: string }; Body: { shape: unknown } }>(
    "/whiteboards/:id/shapes",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.addShape(fastify.prisma, ctx, request.params.id, request.body.shape),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: { shapes: unknown[] } }>(
    "/whiteboards/:id/shapes/batch",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.addShapesBatch(fastify.prisma, ctx, request.params.id, request.body.shapes),
    ),
  );

  fastify.patch<{ Params: { id: string; shapeId: string }; Body: { patch: unknown } }>(
    "/whiteboards/:id/shapes/:shapeId",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.updateShape(fastify.prisma, ctx, request.params.id, request.params.shapeId, request.body.patch),
    ),
  );

  fastify.delete<{ Params: { id: string; shapeId: string } }>(
    "/whiteboards/:id/shapes/:shapeId",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.deleteShapes(fastify.prisma, ctx, request.params.id, [request.params.shapeId]),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: { shapeIds: string[] } }>(
    "/whiteboards/:id/shapes/delete-batch",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.deleteShapes(fastify.prisma, ctx, request.params.id, request.body.shapeIds),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: { connection: unknown } }>(
    "/whiteboards/:id/connections",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.addConnection(fastify.prisma, ctx, request.params.id, request.body.connection),
    ),
  );

  fastify.patch<{ Params: { id: string; connectionId: string }; Body: { patch: unknown } }>(
    "/whiteboards/:id/connections/:connectionId",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.updateConnection(fastify.prisma, ctx, request.params.id, request.params.connectionId, request.body.patch),
    ),
  );

  fastify.delete<{ Params: { id: string; connectionId: string } }>(
    "/whiteboards/:id/connections/:connectionId",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.deleteConnections(fastify.prisma, ctx, request.params.id, [request.params.connectionId]),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: { shapeIds: string[]; parentGroupId?: string | null } }>(
    "/whiteboards/:id/groups",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.addGroup(fastify.prisma, ctx, request.params.id, request.body.shapeIds, request.body.parentGroupId ?? null),
    ),
  );

  fastify.delete<{ Params: { id: string; groupId: string } }>(
    "/whiteboards/:id/groups/:groupId",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.deleteGroup(fastify.prisma, ctx, request.params.id, request.params.groupId),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: AutoLayoutInput }>(
    "/whiteboards/:id/layout",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.autoLayout(fastify.prisma, ctx, request.params.id, request.body),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: { shapeIds: string[]; alignment: AlignAxis } }>(
    "/whiteboards/:id/layout/align",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.alignShapes(fastify.prisma, ctx, request.params.id, request.body.shapeIds, request.body.alignment),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: { shapeIds: string[]; axis: DistributeAxis } }>(
    "/whiteboards/:id/layout/distribute",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.distributeShapes(fastify.prisma, ctx, request.params.id, request.body.shapeIds, request.body.axis),
    ),
  );

  fastify.post<{ Params: { id: string }; Body: { shapeIds: string[]; operation: ZOrderOp } }>(
    "/whiteboards/:id/layout/z-order",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.setZOrder(fastify.prisma, ctx, request.params.id, request.body.shapeIds, request.body.operation),
    ),
  );

  fastify.put<{ Params: { id: string }; Body: { scene: unknown; ifRevision?: number; wordsInShapes?: boolean; editor?: unknown } }>(
    "/whiteboards/:id/scene",
    async (request, reply) => sceneOp(fastify, request, reply, async (ctx) =>
      sceneService.replaceWhiteboardScene(
        fastify.prisma, ctx, request.params.id, request.body.scene,
        typeof request.body.ifRevision === "number" ? request.body.ifRevision : undefined,
        { knowsWords: request.body.wordsInShapes === true },
      ),
      SceneEditorSchema.safeParse(request.body.editor).data,
    ),
  );

  // ─── Embed blocks ─────────────────────────────────────────────

  fastify.post<{
    Params: { pageId: string };
    Body: { whiteboardId: string; blockPosition?: number; parentBlockId?: string | null };
  }>("/pages/:pageId/whiteboard-embeds", { preHandler: requirePageFormat }, async (request, reply) => {
    const ctx = await callerCtxFromPage(fastify, request, request.params.pageId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await embedService.createWhiteboardEmbedBlock(
      fastify.prisma,
      ctx,
      request.params.pageId,
      request.body.whiteboardId,
      request.body.blockPosition,
      request.body.parentBlockId,
    );
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.status(201).send(success(r.data));
  });

  fastify.delete<{ Params: { pageId: string; blockId: string } }>(
    "/pages/:pageId/whiteboard-embeds/:blockId",
    { preHandler: requirePageFormat },
    async (request, reply) => {
      const ctx = await callerCtxFromPage(fastify, request, request.params.pageId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await embedService.deleteWhiteboardEmbedBlock(
        fastify.prisma,
        ctx,
        request.params.pageId,
        request.params.blockId,
      );
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.send(success(r.data));
    },
  );

  // ─── drawio (mxGraph) parallel renderer ───────────────────────

  fastify.get<{ Params: { id: string } }>("/whiteboards/:id/drawio", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.id);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await drawioService.getDrawioXml(fastify.prisma, ctx, request.params.id);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  fastify.put<{ Params: { id: string }; Body: { xml: string } }>(
    "/whiteboards/:id/drawio",
    async (request, reply) => {
      const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.id);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await drawioService.setDrawioXml(fastify.prisma, ctx, request.params.id, request.body.xml ?? "");
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      emitScene(fastify, request.params.id, "whiteboard:scene_changed", {
        whiteboardId: request.params.id,
        actorId: ctx.userId,
        delta: { kind: "scene_replaced" },
      }, socketIdFrom(request));
      return reply.send(success(r.data));
    },
  );

  fastify.delete<{ Params: { id: string } }>("/whiteboards/:id/drawio", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.id);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await drawioService.clearDrawioXml(fastify.prisma, ctx, request.params.id);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    emitScene(fastify, request.params.id, "whiteboard:scene_changed", {
      whiteboardId: request.params.id,
      actorId: ctx.userId,
      delta: { kind: "scene_replaced" },
    }, socketIdFrom(request));
    return reply.send(success(r.data));
  });

  fastify.post<{ Params: { id: string }; Body: { name: string; content?: string } }>(
    "/whiteboards/:id/drawio/pages",
    async (request, reply) => {
      const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.id);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await drawioService.appendDrawioPage(fastify.prisma, ctx, request.params.id, request.body);
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      emitScene(fastify, request.params.id, "whiteboard:scene_changed", {
        whiteboardId: request.params.id,
        actorId: ctx.userId,
        delta: { kind: "scene_replaced" },
      }, socketIdFrom(request));
      return reply.status(201).send(success(r.data));
    },
  );

  fastify.get<{ Params: { id: string } }>("/whiteboards/:id/drawio/pages", async (request, reply) => {
    const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.id);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    const r = await drawioService.listDrawioPages(fastify.prisma, ctx, request.params.id);
    if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
    return reply.send(success(r.data));
  });

  // ─── Export ────────────────────────────────────────────────────

  fastify.post<{ Params: { id: string }; Body: ExportWhiteboardInput }>(
    "/whiteboards/:id/export",
    async (request, reply) => {
      const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.id);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const r = await exportWhiteboardImage(fastify.prisma, ctx, request.params.id, request.body);
      if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
      return reply.send(success(r.data));
    },
  );

  // ─── 063: ownership transfer ───────────────────────────────────
  //
  // Three targets, one service. The route names which kind of thing is being
  // transferred; every rule lives in the service.
  const TRANSFER_TARGETS = [
    { path: "whiteboards", kind: "whiteboard" as const },
    { path: "whiteboard-folders", kind: "whiteboard_folder" as const },
    { path: "diagram-folders", kind: "diagram_folder" as const },
  ];

  for (const t of TRANSFER_TARGETS) {
    // Gated exactly like the transfer: the counts disclose how much someone
    // owns, so the preview is not a weaker permission.
    fastify.get<{ Params: { id: string } }>(`/${t.path}/:id/transfer-preview`, async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const r = await transferService.previewTransfer(fastify.prisma, request.user.id, {
        kind: t.kind,
        id: request.params.id,
      });
      if ("error" in r) return reply.status(transferStatus(r.error)).send(error(r.error, r.message));
      return reply.send(success(r.data));
    });

    fastify.post<{ Params: { id: string }; Body: { recipientId?: string } }>(
      `/${t.path}/:id/transfer`,
      async (request, reply) => {
        if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
        const recipientId = request.body?.recipientId;
        if (!recipientId) return reply.status(400).send(error("VALIDATION", "recipientId is required"));

        const r = await transferService.transferOwnership(
          fastify.prisma,
          request.user.id,
          { kind: t.kind, id: request.params.id },
          recipientId,
        );
        if ("error" in r) return reply.status(transferStatus(r.error)).send(error(r.error, r.message));

        // AFTER the transaction committed, never inside it — a rollback must
        // not announce a change that did not happen.
        const { workspaceId, sourceOwnerId, movedCount } = r.data;
        const rootId = request.params.id;
        const place = t.kind === "whiteboard" ? await placeOf(fastify, rootId) : { workspaceId, projectId: null };
        const payload = { rootType: t.kind, rootId, workspaceId, sourceOwnerId, recipientId, movedCount };
        emitAboutBoard(getSocket(fastify), "whiteboard:ownership_changed", place, payload);

        return reply.send(
          success({
            movedCount: r.data.movedCount,
            leftBehindCount: r.data.leftBehindCount,
            retainedAccess: r.data.retainedAccess,
            transferId: r.data.transferId,
          }),
        );
      },
    );
  }
}

/** Service error code to HTTP. Listed explicitly so a new code surfaces here
 *  as a decision rather than defaulting silently. */
function transferStatus(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  return 400;
}

// ─── Helpers ────────────────────────────────────────────────────

type CallerCtx = { userId: string; workspaceId: string };
type ResolveErr = { error: { code: string; message: string }; status: number };

async function callerCtxFromWorkspace(
  fastify: FastifyInstance,
  request: { user?: { id: string } | null },
  workspaceId: string,
): Promise<CallerCtx | ResolveErr> {
  if (!request.user) return { status: 401, error: { code: "UNAUTHORIZED", message: "Not authenticated" } };
  const member = await fastify.prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId: request.user.id },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) {
    return { status: 404, error: { code: "NOT_FOUND", message: "Not found" } };
  }
  return { userId: request.user.id, workspaceId };
}

async function callerCtxFromPage(
  fastify: FastifyInstance,
  request: { user?: { id: string } | null },
  pageId: string,
): Promise<CallerCtx | ResolveErr> {
  if (!request.user) return { status: 401, error: { code: "UNAUTHORIZED", message: "Not authenticated" } };
  const page = await fastify.prisma.page.findFirst({ where: { id: pageId, deletedAt: null }, select: { workspaceId: true } });
  // A closed page and a missing one give the same answer.
  if (!page || !(await checkPageAccess(fastify.prisma, pageId, request.user.id, "view"))) {
    return { status: 404, error: { code: "NOT_FOUND", message: "Not found" } };
  }
  return callerCtxFromWorkspace(fastify, request, page.workspaceId);
}

async function callerCtxFromWhiteboard(
  fastify: FastifyInstance,
  request: { user?: { id: string } | null },
  whiteboardId: string,
  opts?: { allowDeleted?: boolean },
): Promise<CallerCtx | ResolveErr> {
  if (!request.user) return { status: 401, error: { code: "UNAUTHORIZED", message: "Not authenticated" } };
  const wb = await fastify.prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { workspaceId: true, deletedAt: true, homePageId: true },
  });
  if (!wb || !(await boardPageIsOpen(fastify.prisma, request.user.id, wb.homePageId))) {
    return { status: 404, error: { code: "NOT_FOUND", message: "Not found" } };
  }
  const ctx = await callerCtxFromWorkspace(fastify, request, wb.workspaceId);
  if ("error" in ctx) return ctx;
  if (wb.deletedAt && !opts?.allowDeleted) {
    return { status: 404, error: { code: "WHITEBOARD_DELETED", message: "Whiteboard is deleted" } };
  }
  return ctx;
}

/** Which open draw.io editor saved, and its last change in there: the others then know whether they have them all. */
const SceneEditorSchema = z.object({ id: z.string().max(64), seq: z.number().int().nonnegative() });

async function sceneOp(
  fastify: FastifyInstance,
  request: { user?: { id: string } | null; params: { id: string }; headers?: Record<string, unknown> },
  reply: { status: (code: number) => { send: (b: unknown) => unknown }; send: (b: unknown) => unknown },
  exec: (ctx: CallerCtx) => Promise<{ ok: true; data: { delta: unknown } } | { ok: false; error: { code: string; message: string } }>,
  editor?: z.infer<typeof SceneEditorSchema>,
): Promise<unknown> {
  const ctx = await callerCtxFromWhiteboard(fastify, request, request.params.id);
  if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
  const r = await exec(ctx);
  if (!r.ok) return reply.status(httpFor(r.error.code)).send(error(r.error.code, r.error.message));
  emitScene(fastify, request.params.id, "whiteboard:scene_changed", {
    whiteboardId: request.params.id,
    actorId: ctx.userId,
    delta: r.data.delta,
    revision: (r.data as { revision?: number }).revision,
    editor,
  }, socketIdFrom(request));
  return reply.send(success(r.data));
}

function getSocket(fastify: FastifyInstance) {
  return (fastify as unknown as { socketService?: import("../lib/socket-service.js").SocketService }).socketService ?? null;
}

function emit(fastify: FastifyInstance, workspaceId: string, event: WorkspaceEvent, payload: unknown) {
  const sock = getSocket(fastify);
  if (sock) sock.emitToWorkspace(workspaceId, event, payload);
}

const placeOf = (fastify: FastifyInstance, whiteboardId: string) => placeOfBoard(fastify.prisma, getSocket(fastify), whiteboardId);

export function emitScene(
  fastify: FastifyInstance,
  whiteboardId: string,
  event: string,
  payload: unknown,
  excludeSocketId?: string,
) {
  const sock = getSocket(fastify);
  if (sock) sock.emitToWhiteboard(whiteboardId, event, payload, excludeSocketId);
}

function httpFor(code: string): number {
  switch (code) {
    case "UNAUTHORIZED": return 401;
    case "FORBIDDEN": return 403;
    // On the page and to be stored; the client must not send it again (spec 079 R-D15).
    case PAGE_WRITE_PENDING: return 503;
    case "INVALID_BLOCK_CONTENT": return 400;
    case "STALE_SCENE": return 409;
    case "NOT_FOUND":
    case "WHITEBOARD_DELETED":
    case "SHAPE_NOT_FOUND": return 404;
    case "VALIDATION_ERROR":
    case "SCENE_TOO_LARGE":
    case "IMAGE_TOO_LARGE":
    case "CONNECTION_INVALID":
    case "GROUP_CYCLE":
    case "GROUP_MEMBER_MISSING":
    case "LIBRARY_PERMISSION_INVALID": return 400;
    default: return 500;
  }
}
