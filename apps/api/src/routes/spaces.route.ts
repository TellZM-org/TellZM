import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { GUEST_REFUSED, mayChangeWorkspace } from "../lib/workspace-guard.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import type { SpaceCommentAddedEvent } from "@axon/shared-types";
import {
  CreateSpaceSchema,
  UpdateSpaceSchema,
  CreateSpaceCommentSchema,
  SpaceRoleSchema,
} from "@axon/shared-types";
import * as spaceService from "../services/space/space.service.js";
import * as projectService from "../services/project.service.js";
import * as spaceRoleService from "../services/space/space-role.service.js";
import * as spaceCommentService from "../services/space/space-comment.service.js";
import * as spaceNotificationService from "../services/space/space-notification.service.js";
import * as recordService from "../services/base/base-record.service.js";
import * as spaceAccess from "../services/space/space-access.service.js";
import { convertEntryToTask } from "../services/space/space-entry-task.service.js";
import { linkEntry, listEntryLinks, unlinkEntry } from "../services/space/space-entry-link.service.js";
import { getSpaceViewerAccess, spaceRoleRefusal } from "../services/space/space-permissions.service.js";
import type { SpaceWrite } from "../services/space/space-permissions.service.js";
import { getVisiblePeople, seesPerson, withoutAddress } from "../services/visible-people.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "NAME_CONFLICT") return 409;
  if (code === "VALIDATION") return 400;
  // Entry-write validation codes from base-record.service — listed explicitly
  // so they survive any future change to this mapper's fallback.
  if (code === "FIELD_NOT_IN_CONTENT_TYPE") return 400;
  // Validation, not a server fault — an unmapped code would fall through to 500.
  if (code === "REQUIRED_FIELD_MISSING") return 400;
  if (code === "CONTENT_TYPE_NOT_IN_SPACE") return 400;
  return 400;
}

const CreateTagSchema = z.object({
  name: z.string().min(1).max(80),
  color: z.string().max(10).nullable().optional(),
});

const CreateLinkSchema = z.object({
  targetType: z.string().min(1),
  targetId: z.string().min(1),
});

const ConvertToTaskSchema = z.object({
  projectId: z.string().min(1),
  sectionId: z.string().optional(),
});

const SaveAsTemplateSchema = z.object({
  sourceSpaceId: z.string().min(1),
  name: z.string().min(1).max(100),
  description: z.string().max(2000).nullable().optional(),
  category: z.string().max(80).nullable().optional(),
});

export default async function spacesRoute(fastify: FastifyInstance) {
  // The space the guard below resolved, kept for the role check of the handler.
  const scopes = new WeakMap<FastifyRequest, spaceAccess.SpaceScope>();

  function scopeOf(request: FastifyRequest): spaceAccess.SpaceScope {
    const scope = scopes.get(request);
    if (!scope) throw new Error("The space guard has not run for this request");
    return scope;
  }

  /** Answers 403 and returns true when the caller's role in the space does not cover `write`. */
  async function refuseWrite(request: FastifyRequest, reply: FastifyReply, write: SpaceWrite): Promise<boolean> {
    if (!request.user) throw new Error("refuseWrite needs a signed-in person");
    const refusal = await spaceRoleRefusal(fastify.prisma, scopeOf(request), request.user.id, write);
    if (refusal === null) return false;
    await reply.status(403).send(error("FORBIDDEN", refusal));
    return true;
  }

  // ─── Tenancy guard — runs before EVERY route in this plugin ────────────────
  //
  // Authenticating the caller is not authorising the request: these routes look
  // rows up by URL id and the services underneath do not scope by workspace, so
  // without this a signed-in stranger could read, edit and delete another
  // workspace's spaces by id. Doing it once here (rather than per handler) means
  // a route added later is guarded by default. Every refusal is the same 404 as a
  // genuinely missing id, so a probe learns nothing about what exists.
  //
  // Body-borne ids (`projectId`, `sourceSpaceId`, `templateId`) are not visible
  // here — the handlers/services that take them scope them themselves.
  fastify.addHook("preHandler", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const p = request.params as Record<string, string | undefined>;

    // Content types are addressed without their space — resolve it first.
    let spaceId = p.spaceId;
    if (p.contentTypeId) {
      const owner = await spaceAccess.contentTypeSpaceId(fastify.prisma, p.contentTypeId);
      if (!owner) return reply.status(404).send(error("NOT_FOUND", "Content type not found"));
      spaceId = owner;
    }

    if (spaceId) {
      const scope = await spaceAccess.resolveReachableSpace(fastify.prisma, spaceId, request.user.id);
      if (!scope) {
        return reply
          .status(404)
          .send(error("NOT_FOUND", p.contentTypeId ? "Content type not found" : "Space not found"));
      }
      scopes.set(request, scope);
      // Every other id in the URL must belong to THAT space, or a caller could
      // pair a space of their own with someone else's entry/pin/role.
      const belongs = await spaceAccess.subresourcesBelongToSpace(fastify.prisma, scope, {
        entryId: p.entryId,
        commentId: p.commentId,
        tagId: p.tagId,
        linkId: p.linkId,
        pinId: p.pinId,
        roleId: p.roleId,
      });
      if (!belongs) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      return;
    }

    if (p.workspaceId) {
      // Reading (the space list, templates) is open to anyone who can already see
      // a space there; creating anything needs a real, active membership.
      const allowed =
        request.method === "GET"
          ? await spaceAccess.canReadWorkspaceSpaces(fastify.prisma, p.workspaceId, request.user.id)
          : await spaceAccess.isActiveWorkspaceMember(fastify.prisma, p.workspaceId, request.user.id);
      if (!allowed) return reply.status(404).send(error("NOT_FOUND", "Workspace not found"));
    }
  });

  // ─── Spaces CRUD ──────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/spaces",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await spaceService.listSpaces(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/spaces",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateSpaceSchema, request.body);
      const result = await spaceService.createSpace(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        name: data.name,
        slug: data.slug,
        icon: data.icon ?? null,
        color: data.color ?? null,
        description: data.description ?? null,
        templateId: data.templateId,
        createdById: request.user.id,
        categories: data.categories,
      });
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(
        request.params.workspaceId,
        "space:created",
        { workspaceId: request.params.workspaceId, space: result.data },
      );
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { spaceId: string } }>("/spaces/:spaceId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await spaceService.getSpace(fastify.prisma, request.params.spaceId);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    const viewerAccess = await getSpaceViewerAccess(fastify.prisma, request.params.spaceId, request.user.id);
    return reply.send(success({ ...result.data, viewerAccess }));
  });

  // Feature #6 — a Space's linked Projects.
  // Resolve the space to its workspace, then defer to the project service.
  async function spaceWorkspace(spaceId: string): Promise<string | null> {
    const space = await fastify.prisma.space.findFirst({
      where: { id: spaceId, deletedAt: null },
      select: { workspaceId: true },
    });
    return space?.workspaceId ?? null;
  }

  fastify.get<{ Params: { spaceId: string } }>("/spaces/:spaceId/projects", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const workspaceId = await spaceWorkspace(request.params.spaceId);
    if (!workspaceId) return reply.status(404).send(error("NOT_FOUND", "Space not found"));
    const result = await projectService.listSpaceProjects(fastify.prisma, request.params.spaceId, workspaceId, request.user.id);
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { spaceId: string }; Body: { projectId: string } }>("/spaces/:spaceId/projects", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
    const workspaceId = await spaceWorkspace(request.params.spaceId);
    if (!workspaceId) return reply.status(404).send(error("NOT_FOUND", "Space not found"));
    const projectId = request.body?.projectId;
    if (!projectId) return reply.status(400).send(error("VALIDATION_ERROR", "projectId is required"));
    const result = await projectService.setProjectSpace(fastify.prisma, projectId, workspaceId, request.params.spaceId, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.delete<{ Params: { spaceId: string; projectId: string } }>("/spaces/:spaceId/projects/:projectId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
    const workspaceId = await spaceWorkspace(request.params.spaceId);
    if (!workspaceId) return reply.status(404).send(error("NOT_FOUND", "Space not found"));
    const linked = await fastify.prisma.project.findFirst({
      where: { id: request.params.projectId, spaceId: request.params.spaceId },
      select: { id: true },
    });
    // The text of `setProjectSpace`: a closed project answers like one that is not linked.
    if (!linked) return reply.status(404).send(error("NOT_FOUND", "Project not found in this workspace"));
    const result = await projectService.setProjectSpace(fastify.prisma, request.params.projectId, workspaceId, null, request.user.id);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.patch<{ Params: { spaceId: string } }>("/spaces/:spaceId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
    const data = validate(UpdateSpaceSchema, request.body);
    const result = await spaceService.updateSpace(fastify.prisma, request.params.spaceId, data);
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    fastify.socketService?.emitToWorkspace(
      result.data.workspaceId,
      "space:updated",
      { workspaceId: result.data.workspaceId, space: result.data },
    );
    return reply.send(success(result.data));
  });

  fastify.delete<{ Params: { spaceId: string } }>("/spaces/:spaceId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
    const result = await spaceService.deleteSpace(fastify.prisma, request.params.spaceId);
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    fastify.socketService?.emitToWorkspace(
      result.data.workspaceId,
      "space:deleted",
      { workspaceId: result.data.workspaceId, spaceId: result.data.spaceId },
    );
    return reply.status(204).send();
  });

  // ─── Entries (delegating to base-record.service) ──────────

  fastify.get<{ Params: { spaceId: string }; Querystring: { cursor?: string; limit?: string; sort?: string; filter?: string; communitySort?: string } }>(
    "/spaces/:spaceId/entries",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const space = await fastify.prisma.space.findFirst({
        where: { id: request.params.spaceId, deletedAt: null },
        select: { tableId: true },
      });
      if (!space) return reply.status(404).send(error("NOT_FOUND", "Space not found"));
      const limit = request.query.limit ? parseInt(request.query.limit, 10) : undefined;

      // Parse optional sort: JSON-encoded SortSpec (e.g. [{"fieldId":"__createdAt","direction":"desc"}])
      let sort: import("@axon/shared-types").SortSpec | undefined;
      if (request.query.sort) {
        try { sort = JSON.parse(request.query.sort); } catch { /* ignore bad sort */ }
      }

      // Parse optional filter: JSON-encoded FilterTree
      let filter: import("@axon/shared-types").FilterTree | undefined;
      if (request.query.filter) {
        try { filter = JSON.parse(request.query.filter); } catch { /* ignore bad filter */ }
      }

      const result = await recordService.listRecords(
        fastify.prisma,
        { kind: "custom", id: space.tableId },
        { cursor: request.query.cursor, limit, sort, filter },
      );
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));

      // Attach votes / comment counts / reactions. The list UI reads these off
      // each entry's values under __-prefixed keys; without this the vote
      // buttons render a permanent score of 0 and look broken.
      const {
        loadCommunityData,
        attachCommunityData,
        loadEntryPeopleNames,
        attachEntryPeopleNames,
        isCommunitySort,
        sortByCommunity,
      } = await import("../services/space/space-entry-community.service.js");

      const [community, peopleNames] = await Promise.all([
        loadCommunityData(
          fastify.prisma,
          result.data.items.map((i) => i.id),
          request.user.id,
        ),
        loadEntryPeopleNames(fastify.prisma, result.data.items),
      ]);
      let items = attachEntryPeopleNames(
        attachCommunityData(result.data.items, community),
        peopleNames,
      );

      // hot / most_voted / most_discussed cannot be expressed as a field sort,
      // so they are applied here over the fetched page.
      const communitySort = request.query.communitySort;
      if (isCommunitySort(communitySort)) {
        items = sortByCommunity(items, community, communitySort, Date.now());
      }

      return reply.send(success({ ...result.data, items }));
    },
  );

  fastify.post<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/entries",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // Check contributor+ access
      if (await refuseWrite(request, reply, { kind: "contribute" })) return reply;

      const space = await fastify.prisma.space.findFirst({
        where: { id: request.params.spaceId, deletedAt: null },
        select: { tableId: true, workspaceId: true },
      });
      if (!space) return reply.status(404).send(error("NOT_FOUND", "Space not found"));

      const body = request.body as { values?: Record<string, unknown> };
      const result = await recordService.createRecord(fastify.prisma, {
        tableId: space.tableId,
        values: (body.values ?? {}) as Record<string, import("@axon/shared-types").FieldValue>,
        createdById: request.user.id,
      });
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(
        space.workspaceId,
        "space:entry_created",
        { spaceId: request.params.spaceId, entry: result.data },
      );
      await spaceNotificationService.notifyEntryCreated(fastify.prisma, {
        spaceId: request.params.spaceId,
        entryId: result.data.id,
        actorId: request.user.id,
      });
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "edit", entryIds: [request.params.entryId] })) return reply;
      const body = request.body as { values?: Record<string, unknown> };
      // Snapshot before the write so the notifier can tell a brand-new
      // assignee apart from one who was already on the post.
      const before = await fastify.prisma.baseRecord.findFirst({
        where: { id: request.params.entryId, deletedAt: null },
        select: { values: true },
      });
      const result = await recordService.patchRecord(
        fastify.prisma,
        request.params.entryId,
        (body.values ?? {}) as Record<string, import("@axon/shared-types").FieldValue>,
        { actorId: request.user.id },
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      await spaceNotificationService.notifyEntryUpdated(fastify.prisma, {
        spaceId: request.params.spaceId,
        entryId: request.params.entryId,
        actorId: request.user.id,
        previousValues: (before?.values ?? null) as Record<string, import("@axon/shared-types").FieldValue> | null,
        changedFieldIds: Object.keys(body.values ?? {}),
      });
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "delete", entryIds: [request.params.entryId] })) return reply;
      const result = await recordService.deleteRecord(fastify.prisma, request.params.entryId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  // ─── Comments ─────────────────────────────────────────────

  fastify.get<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/comments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await spaceCommentService.listComments(fastify.prisma, request.params.entryId);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/comments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "contribute" })) return reply;
      const data = validate(CreateSpaceCommentSchema, request.body);
      const result = await spaceCommentService.addComment(fastify.prisma, {
        entryId: request.params.entryId,
        authorId: request.user.id,
        content: data.content,
        parentCommentId: data.parentCommentId,
        ...(data.mentionedUserIds ? { mentionedUserIds: data.mentionedUserIds } : {}),
      });
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      await spaceNotificationService.notifyCommentAdded(fastify.prisma, {
        spaceId: request.params.spaceId,
        entryId: request.params.entryId,
        actorId: request.user.id,
        commentId: result.data.id,
        text: spaceCommentService.commentText(result.data.content),
        mentionedUserIds: result.data.mentionedUserIds,
      });
      const space = await fastify.prisma.space.findFirst({
        where: { id: request.params.spaceId, deletedAt: null },
        select: { workspaceId: true },
      });
      if (space) {
        const payload: SpaceCommentAddedEvent = { spaceId: request.params.spaceId, entryId: request.params.entryId };
        fastify.socketService?.emitToWorkspace(space.workspaceId, "space:comment_added", payload);
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { spaceId: string; commentId: string } }>(
    "/spaces/:spaceId/comments/:commentId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { content?: unknown };
      const result = await spaceCommentService.updateComment(
        fastify.prisma, request.params.commentId, request.user.id, body?.content,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { spaceId: string; commentId: string } }>(
    "/spaces/:spaceId/comments/:commentId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await spaceCommentService.deleteComment(
        fastify.prisma, request.params.commentId, request.user.id,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  // ─── Tags ─────────────────────────────────────────────────

  fastify.get<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/tags",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const tags = await fastify.prisma.spaceTag.findMany({
        where: { spaceId: request.params.spaceId },
        orderBy: { name: "asc" },
      });
      return reply.send(success(tags));
    },
  );

  fastify.post<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/tags",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;

      const data = validate(CreateTagSchema, request.body);
      const tag = await fastify.prisma.spaceTag.create({
        data: {
          spaceId: request.params.spaceId,
          name: data.name,
          color: data.color ?? null,
        },
      });
      return reply.status(201).send(success(tag));
    },
  );

  fastify.delete<{ Params: { spaceId: string; tagId: string } }>(
    "/spaces/:spaceId/tags/:tagId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
      const tag = await fastify.prisma.spaceTag.findUnique({ where: { id: request.params.tagId } });
      if (!tag || tag.spaceId !== request.params.spaceId)
        return reply.status(404).send(error("NOT_FOUND", "Tag not found"));
      await fastify.prisma.spaceTag.delete({ where: { id: request.params.tagId } });
      return reply.status(204).send();
    },
  );

  fastify.post<{ Params: { spaceId: string; entryId: string; tagId: string } }>(
    "/spaces/:spaceId/entries/:entryId/tags/:tagId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "contribute" })) return reply;
      await fastify.prisma.spaceEntryTag.upsert({
        where: {
          entryId_tagId: {
            entryId: request.params.entryId,
            tagId: request.params.tagId,
          },
        },
        create: { entryId: request.params.entryId, tagId: request.params.tagId },
        update: {},
      });
      return reply.status(201).send(success({ entryId: request.params.entryId, tagId: request.params.tagId }));
    },
  );

  fastify.delete<{ Params: { spaceId: string; entryId: string; tagId: string } }>(
    "/spaces/:spaceId/entries/:entryId/tags/:tagId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "contribute" })) return reply;
      await fastify.prisma.spaceEntryTag.deleteMany({
        where: { entryId: request.params.entryId, tagId: request.params.tagId },
      });
      return reply.status(204).send();
    },
  );

  // ─── Roles ────────────────────────────────────────────────

  fastify.get<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/roles",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const visible = await getVisiblePeople(fastify.prisma, request.user.id, scopeOf(request).workspaceId);
      const result = await spaceRoleService.listRoles(fastify.prisma, request.params.spaceId, visible);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.put<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/roles",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;

      const data = validate(SpaceRoleSchema, request.body);
      const result = await spaceRoleService.setRole(fastify.prisma, {
        spaceId: request.params.spaceId,
        subjectType: data.subjectType,
        subjectId: data.subjectId,
        role: data.role,
      });
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { spaceId: string; roleId: string } }>(
    "/spaces/:spaceId/roles/:roleId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
      const result = await spaceRoleService.removeRole(fastify.prisma, request.params.roleId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  // ─── Content Types ────────────────────────────────────────

  fastify.get<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/content-types",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await spaceService.listContentTypes(fastify.prisma, request.params.spaceId);
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/content-types",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
      const body = request.body as { name: string; icon?: string | null; color?: string | null; fieldIds?: string[]; fields?: Array<{ name: string; type: string; config: Record<string, unknown> }> };
      if (!body?.name) return reply.status(400).send(error("BAD_REQUEST", "name is required"));
      const result = await spaceService.createContentType(fastify.prisma, request.params.spaceId, body);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { contentTypeId: string } }>(
    "/space-content-types/:contentTypeId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
      const body = request.body as {
        name?: string;
        icon?: string | null;
        color?: string | null;
        fieldIds?: string[];
        fieldOverrides?: Record<string, unknown>;
        sortOrder?: number;
      };
      const result = await spaceService.updateContentType(fastify.prisma, request.params.contentTypeId, body);
      if (isServiceError(result)) return reply.status(404).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { contentTypeId: string } }>(
    "/space-content-types/:contentTypeId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
      const result = await spaceService.deleteContentType(fastify.prisma, request.params.contentTypeId);
      if (isServiceError(result)) return reply.status(404).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Templates ────────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/space-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { ensureSystemTemplates } = await import("../services/space/seed-templates.js");
      await ensureSystemTemplates(fastify.prisma);
      const result = await spaceService.listTemplates(fastify.prisma, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/space-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!(await mayChangeWorkspace(fastify.prisma, request.params.workspaceId, request.user.id))) {
        return reply.status(403).send(error(GUEST_REFUSED.error, GUEST_REFUSED.message));
      }
      const data = validate(SaveAsTemplateSchema, request.body);
      const result = await spaceService.saveAsTemplate(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        sourceSpaceId: data.sourceSpaceId,
        name: data.name,
        description: data.description ?? undefined,
        category: data.category ?? undefined,
      });
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── Links ────────────────────────────────────────────────

  fastify.post<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/links",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "contribute" })) return reply;
      const data = validate(CreateLinkSchema, request.body);
      const target = { type: data.targetType, id: data.targetId };
      const { workspaceId } = scopeOf(request);
      const result = await linkEntry(fastify.prisma, request.user.id, workspaceId, request.params.entryId, target);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/links",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const links = await listEntryLinks(fastify.prisma, request.user.id, scopeOf(request).workspaceId, request.params.entryId);
      return reply.send(success(links));
    },
  );

  fastify.delete<{ Params: { spaceId: string; entryId: string; linkId: string } }>(
    "/spaces/:spaceId/entries/:entryId/links/:linkId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "contribute" })) return reply;
      const result = await unlinkEntry(fastify.prisma, request.params.entryId, request.params.linkId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  // ─── Reactions ───────────────────────────────────────────

  fastify.post<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/reactions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { reactionType: string };
      if (!body?.reactionType) return reply.status(400).send(error("BAD_REQUEST", "reactionType required"));
      const { toggleReaction } = await import("../services/space/space-reaction.service.js");
      const result = await toggleReaction(fastify.prisma, request.params.entryId, request.user.id, body.reactionType);
      return reply.send(success(result));
    },
  );

  fastify.get<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/reactions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { getReactionCounts, getUserReactions } = await import("../services/space/space-reaction.service.js");
      const [counts, userReactions] = await Promise.all([
        getReactionCounts(fastify.prisma, request.params.entryId),
        getUserReactions(fastify.prisma, request.params.entryId, request.user.id),
      ]);
      return reply.send(success({ counts, userReactions }));
    },
  );

  // ─── Votes ───────────────────────────────────────────────

  fastify.post<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/vote",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { direction: "up" | "down" };
      if (!body?.direction || !["up", "down"].includes(body.direction))
        return reply.status(400).send(error("BAD_REQUEST", "direction must be up or down"));
      const { castVote } = await import("../services/space/space-vote.service.js");
      const result = await castVote(fastify.prisma, request.params.entryId, request.user.id, body.direction);
      return reply.send(success(result));
    },
  );

  fastify.delete<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/vote",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { removeVote } = await import("../services/space/space-vote.service.js");
      const result = await removeVote(fastify.prisma, request.params.entryId, request.user.id);
      return reply.send(success(result));
    },
  );

  // ─── Follow ──────────────────────────────────────────────

  fastify.post<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/follow",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { toggleFollow } = await import("../services/space/space-follow.service.js");
      const result = await toggleFollow(fastify.prisma, request.params.entryId, request.user.id);
      return reply.send(success(result));
    },
  );

  fastify.get<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/follow",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { isFollowing, getFollowerCount } = await import("../services/space/space-follow.service.js");
      const [following, followerCount] = await Promise.all([
        isFollowing(fastify.prisma, request.params.entryId, request.user.id),
        getFollowerCount(fastify.prisma, request.params.entryId),
      ]);
      return reply.send(success({ following, followerCount }));
    },
  );

  // ─── Pins ────────────────────────────────────────────────

  fastify.post<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/pins",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
      const body = request.body as { entryId: string };
      if (!body?.entryId) return reply.status(400).send(error("BAD_REQUEST", "entryId required"));
      const { pinEntry } = await import("../services/space/space-pin.service.js");
      const result = await pinEntry(fastify.prisma, request.params.spaceId, body.entryId, request.user.id);
      if ("error" in result) return reply.status(400).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/pins",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { listPins } = await import("../services/space/space-pin.service.js");
      const pins = await listPins(fastify.prisma, request.params.spaceId);
      return reply.send(success(pins));
    },
  );

  fastify.delete<{ Params: { spaceId: string; pinId: string } }>(
    "/spaces/:spaceId/pins/:pinId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "structure" })) return reply;
      const { unpinEntry } = await import("../services/space/space-pin.service.js");
      // Scoped to the space in the URL (the hook already vetted it; this keeps the
      // service safe if it is ever called from somewhere without that hook).
      const result = await unpinEntry(fastify.prisma, request.params.pinId, request.params.spaceId);
      if ("error" in result) return reply.status(404).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Activity Feed ───────────────────────────────────────

  fastify.get<{ Params: { spaceId: string }; Querystring: { cursor?: string; limit?: string; actionType?: string } }>(
    "/spaces/:spaceId/activity",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { listActivity } = await import("../services/space/space-activity.service.js");
      const result = await listActivity(fastify.prisma, request.params.spaceId, {
        cursor: request.query.cursor,
        limit: Number(request.query.limit) || 50,
        actionType: request.query.actionType,
      });
      return reply.send(success(result));
    },
  );

  // ─── Members ─────────────────────────────────────────────

  fastify.get<{ Params: { spaceId: string } }>(
    "/spaces/:spaceId/members",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const space = await fastify.prisma.space.findFirst({ where: { id: request.params.spaceId, deletedAt: null } });
      if (!space) return reply.status(404).send(error("NOT_FOUND", "Space not found"));
      const roles = await fastify.prisma.spaceRole.findMany({ where: { spaceId: request.params.spaceId } });

      const visible = await getVisiblePeople(fastify.prisma, request.user.id, space.workspaceId);
      const userRoles = roles.filter((r) => r.subjectType === "user" && seesPerson(visible, r.subjectId));
      const teamRoles = roles.filter((r) => r.subjectType === "team");

      const users = userRoles.length
        ? await fastify.prisma.user.findMany({
            where: { id: { in: userRoles.map((r) => r.subjectId) } },
            select: { id: true, name: true, email: true },
          })
        : [];
      const teams = teamRoles.length
        ? await fastify.prisma.team.findMany({
            where: { id: { in: teamRoles.map((r) => r.subjectId) } },
            select: { id: true, name: true, color: true, _count: { select: { members: true } } },
          })
        : [];

      const userMembers = await Promise.all(
        users.map((user) => withoutAddress(visible, user)).map(async (u) => {
          const role = userRoles.find((r) => r.subjectId === u.id)!;
          const entryCount = await fastify.prisma.baseRecord.count({
            where: { tableId: space.tableId, createdById: u.id, deletedAt: null },
          });
          const commentCount = await fastify.prisma.spaceComment.count({
            where: { authorId: u.id, entry: { tableId: space.tableId } },
          });
          return {
            subjectType: "user" as const,
            roleId: role.id,
            userId: u.id,
            name: u.name,
            email: u.email,
            role: role.role,
            entryCount,
            commentCount,
          };
        }),
      );

      const teamMembers = teams.map((t) => {
        const role = teamRoles.find((r) => r.subjectId === t.id)!;
        return {
          subjectType: "team" as const,
          roleId: role.id,
          teamId: t.id,
          name: t.name,
          color: t.color,
          role: role.role,
          memberCount: t._count.members,
        };
      });

      return reply.send(success([...userMembers, ...teamMembers]));
    },
  );

  // ─── Convert to task ──────────────────────────────────────

  fastify.post<{ Params: { spaceId: string; entryId: string } }>(
    "/spaces/:spaceId/entries/:entryId/convert-to-task",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (await refuseWrite(request, reply, { kind: "contribute" })) return reply;
      const data = validate(ConvertToTaskSchema, request.body);

      const result = await convertEntryToTask(fastify.prisma, {
        spaceId: request.params.spaceId,
        entryId: request.params.entryId,
        projectId: data.projectId,
        sectionId: data.sectionId,
        userId: request.user.id,
      });
      if ("error" in result) {
        return reply.status(result.error === "FORBIDDEN" ? 403 : 404).send(error(result.error, result.message));
      }

      return reply.status(201).send(success(result.data));
    },
  );
}
