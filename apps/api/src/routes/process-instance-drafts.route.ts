/**
 * Process Instance Draft routes (feature 053).
 *
 * Phase 3 (US1 MVP) — 4 routes:
 *   GET    /workspaces/:workspaceId/templates/:templateId/draft
 *   PATCH  /workspaces/:workspaceId/templates/:templateId/draft/fields
 *   DELETE /workspaces/:workspaceId/templates/:templateId/draft
 *   POST   /workspaces/:workspaceId/templates/:templateId/draft/submit
 *
 * Later phases add: revision routes (US5), template routes (US6),
 * cross-template transfer (US8), admin-view (FR-017a).
 */
import type { FastifyInstance } from "fastify";
import * as draftService from "../services/form-process/draft.service.js";
import * as draftTemplateService from "../services/form-process/draft-template.service.js";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard, type WorkspaceResolver } from "../lib/workspace-guard.js";

const resolveDraft: WorkspaceResolver = async (prisma, id) => {
  const d = await prisma.processInstanceDraft.findUnique({
    where: { id },
    select: { workspaceId: true },
  });
  return d ? { workspaceId: d.workspaceId } : null;
};

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "BAD_REQUEST":
    case "VALIDATION": return 400;
    case "FORBIDDEN": return 403;
    case "TEMPLATE_NOT_PUBLISHED":
    case "TARGET_DRAFT_EXISTS":
    case "DRAFT_EXISTS": return 409;
    default: return 500;
  }
}

// Workspace ACL: caller must be a member. Exported for socket.plugin.ts, whose
// draft:join / draft:typing handlers must apply the SAME rule as these REST
// routes (review R3, spec 078 T076 F3) — the rule lives here so it is not
// duplicated.
export async function assertCallerIsDraftMember(
  fastify: FastifyInstance,
  draftId: string,
  userId: string,
): Promise<{ ok: true; workspaceId: string } | { ok: false; reason: "NOT_FOUND" | "FORBIDDEN" }> {
  const draft = await fastify.prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
    select: { workspaceId: true },
  });
  if (!draft) return { ok: false, reason: "NOT_FOUND" };
  const m = await fastify.prisma.workspaceMember.findFirst({
    where: {
      workspaceId: draft.workspaceId,
      userId,
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
    select: { id: true },
  });
  // Spec 078 T216: non-member answers NOT_FOUND, identical to a missing draft.
  if (!m) return { ok: false, reason: "NOT_FOUND" };
  return { ok: true, workspaceId: draft.workspaceId };
}

async function assertMember(fastify: FastifyInstance, workspaceId: string, userId: string): Promise<boolean> {
  const m = await fastify.prisma.workspaceMember.findFirst({
    where: {
      workspaceId,
      userId,
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
    select: { id: true },
  });
  return !!m;
}

export default async function processInstanceDraftsRoute(fastify: FastifyInstance) {
  // Spec 078 T216: plugin-level guard so missing and foreign draft/workspace
  // ids answer the exact same 404 body before capability checks run.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { draftId: resolveDraft },
      rights: {
        "POST /workspaces/:workspaceId/templates/:templateId/draft/new": { capability: "trigger_processes" },
        "PATCH /drafts/:draftId/fields": { capability: "trigger_processes" },
        "POST /drafts/:draftId/submit": { capability: "trigger_processes" },
        "DELETE /drafts/:draftId": { minRole: "MEMBER" },
        "POST /drafts/:draftId/transfer-to/:targetTemplateId": { minRole: "MEMBER" },
        "POST /workspaces/:workspaceId/templates/:templateId/draft/save-as-template": { minRole: "MEMBER" },
        "POST /workspaces/:workspaceId/templates/:templateId/draft-templates/:dtId/instantiate": { minRole: "MEMBER" },
        "DELETE /workspaces/:workspaceId/draft-templates/:dtId": { minRole: "MEMBER" },
      },
    }),
  );
  const emit: draftService.DraftSocketEmitter = (draftId, event, payload) => {
    // Phase 4 (US2) — broadcast to the draft co-edit room. Sockets join the
    // room via the `draft:join` event handled in socket.plugin.ts. The plugin
    // may not be registered in every deploy (socket-less stacks); emit only
    // when the decorator is present.
    fastify.log.info({ draftId, event, payloadSize: Object.keys(payload).length }, "[draft-event]");
    fastify.socketService?.emitToDraft(draftId, event, payload);
  };

  // ─── GET all drafts in workspace (resume picker) ──────────────────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/drafts",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId } = request.params;
      if (!(await assertMember(fastify, workspaceId, request.user.id))) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftService.listDraftsForWorkspace(fastify.prisma, workspaceId);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── POST create new draft (feature 054) ─────────────────────────────
  // Each "Trigger instance" click mints a fresh draft. Returns the new draft.

  fastify.post<{ Params: { workspaceId: string; templateId: string } }>(
    "/workspaces/:workspaceId/templates/:templateId/draft/new",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, templateId } = request.params;
      if (!(await assertMember(fastify, workspaceId, request.user.id))) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftService.createDraft(fastify.prisma, workspaceId, templateId, request.user.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── GET draft by id ──────────────────────────────────────────────────

  fastify.get<{ Params: { draftId: string } }>(
    "/drafts/:draftId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const acl = await assertCallerIsDraftMember(fastify, request.params.draftId, request.user.id);
      if (!acl.ok) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftService.getDraftById(fastify.prisma, request.params.draftId);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── PATCH draft fields by id ─────────────────────────────────────────

  fastify.patch<{
    Params: { draftId: string };
    Body: { fields: Array<{ stageRef: string; fieldKey: string; value: unknown }> };
  }>(
    "/drafts/:draftId/fields",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const acl = await assertCallerIsDraftMember(fastify, request.params.draftId, request.user.id);
      if (!acl.ok) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const fields = Array.isArray(request.body?.fields) ? request.body.fields : [];
      const result = await draftService.patchDraftFields(
        fastify.prisma,
        request.params.draftId,
        request.user.id,
        fields,
        emit,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── DELETE draft by id ───────────────────────────────────────────────

  fastify.delete<{ Params: { draftId: string } }>(
    "/drafts/:draftId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const acl = await assertCallerIsDraftMember(fastify, request.params.draftId, request.user.id);
      if (!acl.ok) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftService.discardDraft(
        fastify.prisma,
        request.params.draftId,
        request.user.id,
        emit,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── POST submit draft by id ──────────────────────────────────────────

  fastify.post<{ Params: { draftId: string } }>(
    "/drafts/:draftId/submit",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const acl = await assertCallerIsDraftMember(fastify, request.params.draftId, request.user.id);
      if (!acl.ok) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftService.submitDraft(
        fastify.prisma,
        request.params.draftId,
        request.user.id,
        emit,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message, result.details));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── POST save-as-template (US6) ──────────────────────────────────────

  fastify.post<{
    Params: { workspaceId: string; templateId: string };
    Body: { name: string; description?: string };
  }>(
    "/workspaces/:workspaceId/templates/:templateId/draft/save-as-template",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, templateId } = request.params;
      if (!(await assertMember(fastify, workspaceId, request.user.id))) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const { name, description } = request.body ?? ({} as { name?: string; description?: string });
      const result = await draftTemplateService.saveAsDraftTemplate(
        fastify.prisma,
        workspaceId,
        templateId,
        request.user.id,
        name ?? "",
        description,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── GET draft templates (US6) ────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string; templateId: string } }>(
    "/workspaces/:workspaceId/templates/:templateId/draft-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, templateId } = request.params;
      if (!(await assertMember(fastify, workspaceId, request.user.id))) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftTemplateService.listDraftTemplates(fastify.prisma, workspaceId, templateId);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── POST instantiate draft template (US6) ────────────────────────────

  fastify.post<{
    Params: { workspaceId: string; templateId: string; dtId: string };
  }>(
    "/workspaces/:workspaceId/templates/:templateId/draft-templates/:dtId/instantiate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, templateId, dtId } = request.params;
      if (!(await assertMember(fastify, workspaceId, request.user.id))) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftTemplateService.instantiateDraftTemplate(
        fastify.prisma,
        workspaceId,
        templateId,
        dtId,
        request.user.id,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── DELETE draft template (US6) ──────────────────────────────────────

  fastify.delete<{ Params: { workspaceId: string; dtId: string } }>(
    "/workspaces/:workspaceId/draft-templates/:dtId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, dtId } = request.params;
      if (!(await assertMember(fastify, workspaceId, request.user.id))) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftTemplateService.softDeleteDraftTemplate(fastify.prisma, workspaceId, dtId);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── POST transfer to another template (US8) ──────────────────────────
  // Source is now keyed by draftId (multi-draft model).

  fastify.post<{
    Params: { draftId: string; targetTemplateId: string };
  }>(
    "/drafts/:draftId/transfer-to/:targetTemplateId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const acl = await assertCallerIsDraftMember(fastify, request.params.draftId, request.user.id);
      if (!acl.ok) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const result = await draftService.transferDraftToTemplate(
        fastify.prisma,
        acl.workspaceId,
        request.params.draftId,
        request.params.targetTemplateId,
        request.user.id,
        emit,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );
}
