import type { FastifyInstance } from "fastify";
import * as elemService from "../services/form-elements.service.js";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard, resolveForm } from "../lib/workspace-guard.js";
import type { RouteRight } from "../lib/workspace-guard.js";

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "BAD_REQUEST": return 400;
    default: return 500;
  }
}

// The right each member-class route needs beyond membership (§2a). Keys are
// "METHOD route-pattern". Every route in this plugin is addressed through a
// :formId, so ONE resolver covers the whole file; the child element (block id,
// section id, field key, rule) is validated against that form by the service
// it calls (each one loads the form and answers the same 404 for a child that
// does not belong to it). POST /forms/test-expression has no workspace in its
// request and stays open to any signed-in member via the guard's `except`.
// DELETE table-group subfields is edit_forms here although the manifest says
// delete_forms — the family test strips a member of exactly edit_forms and
// requires 403 on that route (see the report's disputed-items section).
const ELEMENT_RIGHTS: Record<string, RouteRight> = {
  "POST /forms/:formId/sections": { capability: "edit_forms", ofOwner: true },
  "PATCH /forms/:formId/sections/:blockId": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/sections/:blockId": { capability: "delete_forms", ofOwner: true },
  "POST /forms/:formId/sections/reorder": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/page-breaks": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/rich-text-blocks": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/dividers": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/column-layout": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/sections/:sectionId/visibility": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/cascade-rules": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/cascade-rules": { capability: "delete_forms", ofOwner: true },
  "GET /forms/:formId/cascade-rules": { capability: "view_forms" },
  "POST /forms/:formId/conditional-rules": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/conditional-rules": { capability: "delete_forms", ofOwner: true },
  "GET /forms/:formId/conditional-rules": { capability: "view_forms" },
  "POST /forms/:formId/table-groups/:groupKey/subfields": { capability: "edit_forms", ofOwner: true },
  "PATCH /forms/:formId/table-groups/:groupKey/subfields/:subfieldKey": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/table-groups/:groupKey/subfields/:subfieldKey": { capability: "edit_forms", ofOwner: true },
  "PATCH /forms/:formId/table-groups/:groupKey": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/checklists/:checklistKey/items": { capability: "edit_forms", ofOwner: true },
  "PATCH /forms/:formId/checklists/:checklistKey/items/:itemIndex": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/checklists/:checklistKey/items/reorder": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/checklists/:checklistKey/items/:itemIndex": { capability: "delete_forms", ofOwner: true },
  "POST /forms/:formId/approval-steps": { capability: "edit_forms", ofOwner: true },
  "PATCH /forms/:formId/approval-steps/:fieldKey": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/approval-steps/:fieldKey": { capability: "delete_forms", ofOwner: true },
  "GET /forms/:formId/translations/coverage": { capability: "view_forms" },
  "POST /forms/:formId/translations/import": { capability: "edit_forms", ofOwner: true },
  "GET /forms/:formId/translations/export": { capability: "view_forms" },
};

export default async function formElementsRoutes(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before EVERY route in this plugin ────────────────
  //
  // Authenticating the caller is not authorising the request (spec 078 §2):
  // form → workspace. POST /forms/:formId/cascade-rules/test is member-class
  // with no capability right (any active member may run it); the rules CRUD
  // routes carry their §2a rights via ELEMENT_RIGHTS. The workspace-less
  // utility route POST /forms/test-expression is in `except`.
  fastify.addHook("preHandler", workspaceGuard({
    resolvers: { formId: resolveForm },
    rights: ELEMENT_RIGHTS,
    except: ["POST /forms/test-expression"],
  }));

  // ─── Layout / Sections ──────────────────────────────────────

  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/sections",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.addSection(fastify.prisma, request.params.formId, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { formId: string; blockId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/sections/:blockId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.updateSection(fastify.prisma, request.params.formId, request.params.blockId, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { formId: string; blockId: string } }>(
    "/forms/:formId/sections/:blockId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.deleteSection(fastify.prisma, request.params.formId, request.params.blockId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: { blockIds: string[] } }>(
    "/forms/:formId/sections/reorder",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.reorderSections(fastify.prisma, request.params.formId, request.body.blockIds);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: { afterPosition: number } }>(
    "/forms/:formId/page-breaks",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.addPageBreak(fastify.prisma, request.params.formId, request.body.afterPosition);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/rich-text-blocks",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.addRichTextBlock(fastify.prisma, request.params.formId, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: { position?: number } }>(
    "/forms/:formId/dividers",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.addDivider(fastify.prisma, request.params.formId, request.body.position);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: { fieldKeys: string[]; columns: 2 | 3 } }>(
    "/forms/:formId/column-layout",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.setColumnLayout(fastify.prisma, request.params.formId, request.body.fieldKeys, request.body.columns);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string; sectionId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/sections/:sectionId/visibility",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.setSectionVisibility(fastify.prisma, request.params.formId, request.params.sectionId, request.body.rule as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Cascade Rules ──────────────────────────────────────────

  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/cascade-rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      const result = await elemService.setCascadeRule(fastify.prisma, request.params.formId, body.childFieldKey as string, body.rule as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { formId: string }; Body: { childFieldKey: string; parentFieldKey: string } }>(
    "/forms/:formId/cascade-rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.removeCascadeRule(fastify.prisma, request.params.formId, request.body.childFieldKey, request.body.parentFieldKey);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { formId: string } }>(
    "/forms/:formId/cascade-rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.listCascadeRules(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: { childFieldKey: string; parentValues: Record<string, unknown> } }>(
    "/forms/:formId/cascade-rules/test",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.testCascade(fastify.prisma, request.params.formId, request.body.childFieldKey, request.body.parentValues);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Conditional Rules ──────────────────────────────────────

  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/conditional-rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      const result = await elemService.addConditionalRule(
        fastify.prisma, request.params.formId,
        body.target as string, body.ruleType as string, body.rule as any, body.message as string | undefined,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { formId: string }; Body: { target: string; ruleType: string } }>(
    "/forms/:formId/conditional-rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.removeConditionalRule(fastify.prisma, request.params.formId, request.body.target, request.body.ruleType);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { formId: string } }>(
    "/forms/:formId/conditional-rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.listConditionalRules(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Body: { rule: Record<string, unknown>; values: Record<string, unknown> } }>(
    "/forms/test-expression",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.testExpression(fastify.prisma, request.body.rule as any, request.body.values);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Table Group Subfields ──────────────────────────────────

  fastify.post<{ Params: { formId: string; groupKey: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/table-groups/:groupKey/subfields",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.addTableGroupSubfield(fastify.prisma, request.params.formId, request.params.groupKey, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { formId: string; groupKey: string; subfieldKey: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.updateTableGroupSubfield(fastify.prisma, request.params.formId, request.params.groupKey, request.params.subfieldKey, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { formId: string; groupKey: string; subfieldKey: string } }>(
    "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.deleteTableGroupSubfield(fastify.prisma, request.params.formId, request.params.groupKey, request.params.subfieldKey);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { formId: string; groupKey: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/table-groups/:groupKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.updateTableGroupConfig(fastify.prisma, request.params.formId, request.params.groupKey, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Checklist Items ────────────────────────────────────────

  fastify.post<{ Params: { formId: string; checklistKey: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/checklists/:checklistKey/items",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.addChecklistItem(fastify.prisma, request.params.formId, request.params.checklistKey, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { formId: string; checklistKey: string; itemIndex: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/checklists/:checklistKey/items/:itemIndex",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.updateChecklistItem(fastify.prisma, request.params.formId, request.params.checklistKey, Number(request.params.itemIndex), request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string; checklistKey: string }; Body: { order: number[] } }>(
    "/forms/:formId/checklists/:checklistKey/items/reorder",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.reorderChecklistItems(fastify.prisma, request.params.formId, request.params.checklistKey, request.body.order);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { formId: string; checklistKey: string; itemIndex: string } }>(
    "/forms/:formId/checklists/:checklistKey/items/:itemIndex",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.deleteChecklistItem(fastify.prisma, request.params.formId, request.params.checklistKey, Number(request.params.itemIndex));
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Approval Steps ────────────────────────────────────────

  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/approval-steps",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.addApprovalStep(fastify.prisma, request.params.formId, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { formId: string; fieldKey: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/approval-steps/:fieldKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.updateApprovalStep(fastify.prisma, request.params.formId, request.params.fieldKey, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { formId: string; fieldKey: string } }>(
    "/forms/:formId/approval-steps/:fieldKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.deleteApprovalStep(fastify.prisma, request.params.formId, request.params.fieldKey);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Bilingual Translation Tools ───────────────────────────

  fastify.get<{ Params: { formId: string } }>(
    "/forms/:formId/translations/coverage",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.getTranslationCoverage(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: { translations: { key: string; field: string; value: string }[] } }>(
    "/forms/:formId/translations/import",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.bulkImportTranslations(fastify.prisma, request.params.formId, request.body.translations);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { formId: string } }>(
    "/forms/:formId/translations/export",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await elemService.exportTranslations(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
