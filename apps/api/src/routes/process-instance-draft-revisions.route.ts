/**
 * Process Instance Draft Revision routes (feature 053, US5).
 *
 * 4 routes:
 *   GET   /drafts/:draftId/revisions
 *   GET   /drafts/:draftId/revisions/:version/diff?vs=current|<n>
 *   POST  /drafts/:draftId/revisions/:version/restore
 *   PATCH /drafts/:draftId/revisions/:version/note
 */
import type { FastifyInstance } from "fastify";
import * as svc from "../services/form-process/draft-revision.service.js";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import { resolveDraft } from "./process-instance-drafts.route.js";
import { PERSON } from "../lib/person-select.js";

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "BAD_REQUEST":
    case "VALIDATION": return 400;
    case "FORBIDDEN": return 403;
    default: return 500;
  }
}

export default async function processInstanceDraftRevisionsRoute(fastify: FastifyInstance) {
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { draftId: resolveDraft },
      rights: {
        "GET /drafts/:draftId/revisions": { capability: "trigger_processes" },
        "GET /drafts/:draftId/revisions/:version/diff": { capability: "trigger_processes" },
        "POST /drafts/:draftId/revisions/:version/restore": { capability: "trigger_processes" },
        "PATCH /drafts/:draftId/revisions/:version/note": { capability: "trigger_processes" },
      },
    }),
  );

  // ─── GET revision list ─────────────────────────────────────────────────

  fastify.get<{ Params: { draftId: string } }>(
    "/drafts/:draftId/revisions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { draftId } = request.params;
      const result = await svc.listRevisions(fastify.prisma, draftId);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── GET diff ──────────────────────────────────────────────────────────

  fastify.get<{
    Params: { draftId: string; version: string };
    Querystring: { vs?: string };
  }>(
    "/drafts/:draftId/revisions/:version/diff",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { draftId, version } = request.params;
      const v = Number.parseInt(version, 10);
      if (!Number.isFinite(v) || v <= 0) {
        return reply.status(400).send(error("BAD_REQUEST", "Invalid revision version."));
      }
      const vsParam = request.query?.vs;
      const vs: number | "current" =
        vsParam === undefined || vsParam === "current"
          ? "current"
          : Number.parseInt(vsParam, 10);
      if (typeof vs === "number" && (!Number.isFinite(vs) || vs <= 0)) {
        return reply.status(400).send(error("BAD_REQUEST", "Invalid vs parameter."));
      }
      const result = await svc.getRevisionDiff(fastify.prisma, draftId, v, vs);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── POST restore ──────────────────────────────────────────────────────

  fastify.post<{ Params: { draftId: string; version: string } }>(
    "/drafts/:draftId/revisions/:version/restore",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { draftId, version } = request.params;
      const v = Number.parseInt(version, 10);
      if (!Number.isFinite(v) || v <= 0) {
        return reply.status(400).send(error("BAD_REQUEST", "Invalid revision version."));
      }
      const result = await svc.restoreRevision(fastify.prisma, draftId, v, request.user.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      // Broadcast restored event so co-editors reload.
      const editor = await fastify.prisma.user.findUnique({
        where: { id: request.user.id },
        select: PERSON,
      });
      fastify.socketService?.emitToDraft(draftId, "draft:revision_restored", {
        draftId,
        restoredFromVersion: result.data.restoredFromVersion,
        by: { id: request.user.id, name: editor?.name ?? null },
        savedAt: result.data.newDraftSavedAt,
      });
      // Also emit a draft:updated so the editor surface re-syncs values immediately.
      const fullValues = result.data.payload.values;
      const flatUpdates: Array<{ stageRef: string; fieldKey: string; value: unknown; by: string; at: string }> = [];
      for (const [stageRef, fieldMap] of Object.entries(fullValues)) {
        for (const [fieldKey, value] of Object.entries(fieldMap)) {
          flatUpdates.push({
            stageRef,
            fieldKey,
            value,
            by: request.user.id,
            at: result.data.newDraftSavedAt,
          });
        }
      }
      fastify.socketService?.emitToDraft(draftId, "draft:updated", {
        draftId,
        fieldUpdates: flatUpdates,
        lastEditedBy: { id: request.user.id, name: editor?.name ?? null },
        savedAt: result.data.newDraftSavedAt,
      });
      return reply.send(success({
        restoredFromVersion: result.data.restoredFromVersion,
        newDraftSavedAt: result.data.newDraftSavedAt,
      }));
    },
  );

  // ─── PATCH note ────────────────────────────────────────────────────────

  fastify.patch<{
    Params: { draftId: string; version: string };
    Body: { note: string | null };
  }>(
    "/drafts/:draftId/revisions/:version/note",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { draftId, version } = request.params;
      const v = Number.parseInt(version, 10);
      if (!Number.isFinite(v) || v <= 0) {
        return reply.status(400).send(error("BAD_REQUEST", "Invalid revision version."));
      }
      const note = request.body?.note ?? null;
      if (note !== null && typeof note !== "string") {
        return reply.status(400).send(error("BAD_REQUEST", "note must be a string or null."));
      }
      const result = await svc.setRevisionNote(fastify.prisma, draftId, v, note);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
