import type { FastifyInstance, FastifyRequest } from "fastify";
import * as formService from "../services/form.service.js";
import * as autoService from "../services/form-automation.service.js";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { fieldIdOf, isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { requireCapability, resolveWorkspaceFromForm } from "../lib/require-capability.js";
import {
  workspaceGuard,
  resolveForm,
  resolveFormSubmission,
  resolveFormAutomation,
} from "../lib/workspace-guard.js";
import type { RouteRight } from "../lib/workspace-guard.js";
import { emitEvent } from "../services/outbound-events/event-bus.js";
import { clientAddress } from "../lib/client-address.js";
import { mayReadForm } from "../services/form-process/step-holder-access.js";

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "FORM_NOT_AVAILABLE": return 404;
    case "UNAUTHORIZED": return 401;
    case "FORBIDDEN": return 403;
    case "CAPTCHA_FAILED": return 403;
    case "FORM_NOT_PUBLISHED": return 409;
    case "DUPLICATE_SUBMISSION": return 409;
    case "FORM_SUBMISSION_QUOTA_EXCEEDED": return 429;
    case "SUBMISSION_BUSY": return 429;
    case "VALIDATION": case "BAD_REQUEST": case "UNKNOWN_FIELD": case "IDENTIFIER_REQUIRED": return 400;
    default: return 500;
  }
}

// Per-(ip, token, route) rate-limit for the anonymous public-form routes,
// mirroring base-form-views.route.ts so one form's traffic cannot exhaust
// another's budget. The address is clientAddress(), not request.ip: on the
// production hosting platform request.ip is an edge node shared by many
// visitors (spec 078 T020).
function publicFormRateLimitConfig(routeTag: string, max: number) {
  return {
    rateLimit: {
      max,
      timeWindow: "1 minute" as const,
      keyGenerator: (request: FastifyRequest): string => {
        const token = (request.params as { token?: string } | undefined)?.token ?? "";
        return `${clientAddress(request)}:${token}:${routeTag}`;
      },
    },
  } as const;
}

// The right each member-class route needs beyond membership (§2a). Keys are
// "METHOD route-pattern". The two utility routes with no workspace in their
// request (validate-schema) and the anonymous public-token routes are in the
// guard's `except` below. GET /forms/:formId/public keeps today's edit_forms
// (stricter than the manifest's view_forms — see access-manifest.ts).
const FORMS_RIGHTS: Record<string, RouteRight> = {
  "GET /workspaces/:workspaceId/forms": { capability: "view_forms" },
  // GET /forms/:formId is not listed: membership here, then view_forms or holding a process step whose
  // form it is (services/form-process/step-holder-access.ts) in the handler.
  "GET /workspaces/:workspaceId/forms/by-slug/:slug": { capability: "view_forms" },
  "POST /workspaces/:workspaceId/forms": { capability: "create_forms" },
  "POST /workspaces/:workspaceId/forms/from-schema": { capability: "create_forms" },
  "PATCH /forms/:formId": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId": { capability: "delete_forms", ofOwner: true },
  "POST /forms/:formId/publish": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/archive": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/draft": { capability: "edit_forms", ofOwner: true },
  // Clone needs BOTH edit_forms (here, per the manifest) and create_forms
  // (route-level preHandler kept below, today's right).
  "POST /forms/:formId/clone": { capability: "edit_forms", anyReach: "makes something new; create_forms is asked too" },
  "GET /forms/:formId/public": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/public/enable": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/public/disable": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/public/rotate": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/fields": { capability: "edit_forms", ofOwner: true },
  "PATCH /forms/:formId/fields/:fieldKey": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/fields/:fieldKey": { capability: "delete_forms", ofOwner: true },
  "POST /forms/:formId/fields/reorder": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/links": { capability: "edit_forms", ofOwner: true },
  "DELETE /forms/:formId/links": { capability: "edit_forms", ofOwner: true },
  "POST /forms/:formId/submit": { capability: "submit_forms" },
  "GET /forms/:formId/submissions": { capability: "manage_form_submissions", ofOwner: true },
  "PATCH /submissions/:submissionId/values": { capability: "manage_form_submissions", ofOwner: true },
  "POST /submissions/:submissionId/transition": { capability: "manage_form_submissions", ofOwner: true },
  "GET /forms/:formId/submissions/export": { capability: "manage_form_submissions", ofOwner: true },
  "DELETE /forms/:formId/submissions/:submissionId": { capability: "manage_form_submissions", ofOwner: true },
  "GET /forms/:formId/automations": { capability: "view_forms" },
  "POST /forms/:formId/automations": { capability: "edit_forms", ofOwner: true },
  "PATCH /form-automations/:automationId": { capability: "edit_forms", ofOwner: true },
  "DELETE /form-automations/:automationId": { capability: "delete_forms", ofOwner: true },
};

export default async function formsRoutes(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before EVERY route in this plugin ────────────────
  //
  // Authenticating the caller is not authorising the request (spec 078 §2):
  // these routes look rows up by URL id and the services underneath are also
  // called by assistant tools and workers, so the membership check lives here
  // once. Resolvers map URL ids to their owning workspace; a :submissionId in
  // the same URL as a :formId must belong to that form (`belongs`). Body-borne
  // ids (link entityType/entityId) are enforced in form.service.ts instead —
  // the guard only sees URL params. The anonymous /forms/public/:token routes,
  // the workspace-less utility route, and GET /entity-forms (no workspace id
  // in its URL at all; its membership rule lives in formService.getLinkedForms
  // so an entity with no linked forms keeps answering 200 []) are in `except`.
  // Every refusal before the right check is the same 404 body as a genuinely
  // missing id.
  fastify.addHook("preHandler", workspaceGuard({
    resolvers: {
      formId: resolveForm,
      submissionId: resolveFormSubmission,
      automationId: resolveFormAutomation,
    },
    belongs: formService.submissionBelongsToForm,
    rights: FORMS_RIGHTS,
    except: [
      "POST /forms/validate-schema",
      "GET /forms/public/:token",
      "POST /forms/public/:token/submit",
      "GET /entity-forms/:entityType/:entityId",
    ],
  }));

  // ─── Form CRUD ──────────────────────────────────────────────

  // List workspace forms
  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string | undefined> }>(
    "/workspaces/:workspaceId/forms",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.listForms(fastify.prisma, request.params.workspaceId, {
        status: request.query.status,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Get single form
  fastify.get<{ Params: { formId: string } }>(
    "/forms/:formId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!(await mayReadForm(fastify.prisma, request.user.id, request.guardedWorkspaceId ?? "", request.params.formId))) {
        return reply.status(403).send(error("FORBIDDEN", "You do not have permission to do this"));
      }
      const result = await formService.getForm(fastify.prisma, request.params.formId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Get form by slug
  fastify.get<{ Params: { workspaceId: string; slug: string } }>(
    "/workspaces/:workspaceId/forms/by-slug/:slug",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.getFormBySlug(fastify.prisma, request.params.workspaceId, request.params.slug, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Create form. A body of the wrong shape answers 400 VALIDATION_ERROR, not a 500 from the database.
  type CreateFormInput = Parameters<typeof formService.createForm>[3];
  const CreateFormBody = z.object({
    name: z.string().trim().min(1).max(200),
    slug: z.string().max(120).optional(),
    description: z.string().max(5000).optional(),
    icon: z.string().max(100).optional(),
    fields: z.array(z.object({ key: z.string().min(1), type: z.string().min(1), label: z.string() }).passthrough()).default([]),
    settings: z.record(z.string(), z.unknown()).optional(),
    defaultLanguage: z.string().max(10).optional(),
  });
  fastify.post<{ Params: { workspaceId: string }; Body: unknown }>(
    "/workspaces/:workspaceId/forms",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(CreateFormBody, request.body);
      const result = await formService.createForm(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        {
          ...body,
          // The field and settings shapes are checked by the service as it builds the table.
          fields: body.fields as CreateFormInput["fields"],
          settings: body.settings as CreateFormInput["settings"],
        },
      );
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // Create form from full schema (bulk)
  fastify.post<{ Params: { workspaceId: string }; Body: Record<string, unknown> }>(
    "/workspaces/:workspaceId/forms/from-schema",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      const result = await formService.createFormFromSchema(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        body.schema as any,
        body.dryRun === true,
      );
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // Validate form schema (no persist)
  fastify.post<{ Body: Record<string, unknown> }>(
    "/forms/validate-schema",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      const result = await formService.validateFormSchema(body.fields as any[], body.layout as any[]);
      return reply.send(success(result));
    },
  );

  // Update form
  fastify.patch<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.updateForm(fastify.prisma, request.params.formId, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Delete form
  fastify.delete<{ Params: { formId: string } }>(
    "/forms/:formId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.deleteForm(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Form Status Transitions ────────────────────────────────

  // Publish form
  fastify.post<{ Params: { formId: string } }>(
    "/forms/:formId/publish",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.transitionFormStatus(fastify.prisma, request.params.formId, "published");
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Archive form
  fastify.post<{ Params: { formId: string } }>(
    "/forms/:formId/archive",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.transitionFormStatus(fastify.prisma, request.params.formId, "archived");
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Revert to draft
  fastify.post<{ Params: { formId: string } }>(
    "/forms/:formId/draft",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.transitionFormStatus(fastify.prisma, request.params.formId, "draft");
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Clone form
  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/clone",
    { preHandler: requireCapability("create_forms", resolveWorkspaceFromForm()) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.cloneForm(
        fastify.prisma, request.params.formId, request.user.id,
        { name: request.body.name as string | undefined, slug: request.body.slug as string | undefined },
      );
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── Public submission settings (feature 073, authenticated) ────────────

  // Read public state
  fastify.get<{ Params: { formId: string } }>(
    "/forms/:formId/public",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.getFormPublicState(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Enable public submissions
  fastify.post<{ Params: { formId: string } }>(
    "/forms/:formId/public/enable",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.enableFormPublic(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Disable public submissions (keeps the token)
  fastify.post<{ Params: { formId: string } }>(
    "/forms/:formId/public/disable",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.disableFormPublic(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Rotate the public link
  fastify.post<{ Params: { formId: string } }>(
    "/forms/:formId/public/rotate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.rotateFormPublicToken(fastify.prisma, request.params.formId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Public (anonymous) form routes — no auth (auth.plugin PUBLIC_PREFIXES) ──

  // Public form schema
  fastify.get<{ Params: { token: string } }>(
    "/forms/public/:token",
    { config: publicFormRateLimitConfig("form-public-schema", 120) },
    async (request, reply) => {
      const result = await formService.loadPublicFormByToken(fastify.prisma, request.params.token);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Anonymous submission
  fastify.post<{ Params: { token: string }; Body: { values?: Record<string, unknown>; captchaToken?: string; language?: string } }>(
    "/forms/public/:token/submit",
    { config: publicFormRateLimitConfig("form-public-submit", 30) },
    async (request, reply) => {
      const values = request.body?.values ?? {};
      const result = await formService.submitPublicForm(fastify.prisma, request.params.token, values, {
        redis: fastify.redis,
        captchaToken: request.body?.captchaToken,
        ip: clientAddress(request),
        language: request.body?.language,
      });
      if (isServiceError(result)) {
        const fieldId = fieldIdOf(result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message, fieldId ? { fieldId } : undefined));
      }
      // Fire form automations on a real new submission (not a honeypot discard
      // or an update), mirroring the authenticated submit route.
      if (result.data.outcome === "created" && result.data.submissionId) {
        const frm = await fastify.prisma.form.findFirst({
          where: { publicToken: request.params.token },
          select: { id: true, workspaceId: true, createdById: true },
        });
        if (frm) {
          autoService
            .executeFormAutomations(fastify.prisma, frm.id, "submission_created", {
              submissionId: result.data.submissionId,
              values,
              userId: frm.createdById, // no authenticated submitter; attribute to the form owner
              actorId: null, // anonymous: the events name no actor (FR-020)
              workspaceId: frm.workspaceId,
            })
            .catch(() => {});
          fireAndForget(emitEvent(fastify.prisma, frm.workspaceId, "form.submitted", {
            formId: frm.id,
            submissionId: result.data.submissionId,
            values,
          }), "forms:form-submitted-event");
        }
      }
      const status = result.data.outcome === "created" ? 201 : 200;
      return reply.status(status).send(success({ ok: true, ...result.data }));
    },
  );

  // ─── Field-level CRUD ───────────────────────────────────────

  // Add field
  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/fields",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      const result = await formService.addField(
        fastify.prisma, request.params.formId,
        body.field as any,
        body.position as number | undefined,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // Update field
  fastify.patch<{ Params: { formId: string; fieldKey: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/fields/:fieldKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.updateField(
        fastify.prisma, request.params.formId, request.params.fieldKey, request.body as any,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Delete field
  fastify.delete<{ Params: { formId: string; fieldKey: string } }>(
    "/forms/:formId/fields/:fieldKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.deleteField(fastify.prisma, request.params.formId, request.params.fieldKey);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Reorder fields
  fastify.post<{ Params: { formId: string }; Body: { fieldKeys: string[] } }>(
    "/forms/:formId/fields/reorder",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.reorderFields(fastify.prisma, request.params.formId, request.body.fieldKeys);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Entity Links ──────────────────────────────────────────

  // Link form to entity
  fastify.post<{ Params: { formId: string }; Body: { entityType: string; entityId: string } }>(
    "/forms/:formId/links",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { entityType, entityId } = request.body;
      const result = await formService.linkForm(fastify.prisma, request.params.formId, request.user.id, entityType, entityId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // Unlink form from entity
  fastify.delete<{ Params: { formId: string }; Body: { entityType: string; entityId: string } }>(
    "/forms/:formId/links",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { entityType, entityId } = request.body;
      const result = await formService.unlinkForm(fastify.prisma, request.params.formId, request.user.id, entityType, entityId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Get forms linked to a specific entity — no workspace id in the URL, so
  // this route is outside the plugin guard; getLinkedForms enforces membership
  // itself (unlinked entities answer 200 [] for any signed-in caller).
  fastify.get<{ Params: { entityType: string; entityId: string } }>(
    "/entity-forms/:entityType/:entityId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.getLinkedForms(
        fastify.prisma, request.params.entityType, request.params.entityId, request.user.id,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Submissions ────────────────────────────────────────────

  // Submit form
  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/submit",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      const source = body.source as { type: string; entityId: string; entityName: string } | undefined;
      const result = await formService.submitForm(
        fastify.prisma,
        request.params.formId,
        request.user.id,
        body.values as Record<string, unknown>,
        source,
        body.language as string | undefined,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      // Execute automations (fire-and-forget)
      const frm = await fastify.prisma.form.findUnique({ where: { id: request.params.formId }, select: { workspaceId: true } });
      if (frm) {
        autoService.executeFormAutomations(
          fastify.prisma, request.params.formId, "submission_created",
          { submissionId: (result.data as any).submissionId, values: body.values as Record<string, unknown>, userId: request.user.id, actorId: request.user.id, workspaceId: frm.workspaceId },
        ).catch(() => {});
        fireAndForget(emitEvent(fastify.prisma, frm.workspaceId, "form.submitted", {
          formId: request.params.formId,
          submissionId: (result.data as { submissionId?: string }).submissionId,
          values: body.values,
        }), "forms:form-submitted-event");
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // List form submissions (with filters)
  fastify.get<{ Params: { formId: string }; Querystring: Record<string, string | undefined> }>(
    "/forms/:formId/submissions",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await formService.listSubmissions(fastify.prisma, request.params.formId, request.user.id, {
        limit: q.limit ? Number(q.limit) : undefined,
        cursor: q.cursor,
        status: q.status as any,
        submitterId: q.submitterId,
        dateFrom: q.dateFrom,
        dateTo: q.dateTo,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Update submission values
  fastify.patch<{ Params: { submissionId: string }; Body: { values: Record<string, unknown> } }>(
    "/submissions/:submissionId/values",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.updateSubmissionValues(fastify.prisma, request.params.submissionId, request.body.values);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Transition submission status
  fastify.post<{ Params: { submissionId: string }; Body: { status: string } }>(
    "/submissions/:submissionId/transition",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.transitionSubmissionStatus(
        fastify.prisma, request.params.submissionId, request.body.status as any, request.user.id,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Export submissions as CSV
  fastify.get<{ Params: { formId: string }; Querystring: Record<string, string | undefined> }>(
    "/forms/:formId/submissions/export",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await formService.exportSubmissionsCsv(
        fastify.prisma, request.params.formId, request.user.id,
        { status: q.status as any, dateFrom: q.dateFrom, dateTo: q.dateTo },
        (q.language as "en" | "ar" | "both") ?? "en",
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      reply.header("Content-Type", "text/csv; charset=utf-8");
      reply.header("Content-Disposition", `attachment; filename="submissions.csv"`);
      return reply.send(result.data.csv);
    },
  );

  // Delete submission
  fastify.delete<{ Params: { formId: string; submissionId: string } }>(
    "/forms/:formId/submissions/:submissionId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await formService.deleteSubmission(fastify.prisma, request.params.formId, request.params.submissionId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Automation CRUD ─────────────────────────────────────

  fastify.get<{ Params: { formId: string } }>(
    "/forms/:formId/automations",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await autoService.listAutomations(fastify.prisma, request.params.formId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { formId: string }; Body: Record<string, unknown> }>(
    "/forms/:formId/automations",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await autoService.createAutomation(fastify.prisma, request.params.formId, request.user.id, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { automationId: string }; Body: Record<string, unknown> }>(
    "/form-automations/:automationId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await autoService.updateAutomation(fastify.prisma, request.params.automationId, request.user.id, request.body);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { automationId: string } }>(
    "/form-automations/:automationId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await autoService.deleteAutomation(fastify.prisma, request.params.automationId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
