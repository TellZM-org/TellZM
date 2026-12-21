// 058 US 10 — public Form-view routes (no Clerk).
// 062 — space-aware submissions: richer error codes, created-vs-updated outcome.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { success, error } from "../lib/response.js";
import { fieldIdOf, isServiceError } from "../lib/service-result.js";
import { clientAddress } from "../lib/client-address.js";
import * as svc from "../services/base/base-form-view.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "REQUIRES_AUTH") return 401;
  // The identifier has already submitted on a once-only form. 409 rather than
  // 400: the submission is well-formed, it conflicts with existing state.
  if (code === "DUPLICATE_SUBMISSION") return 409;
  if (code === "FORM_SUBMISSION_QUOTA_EXCEEDED") return 429;
  if (code === "SUBMISSION_BUSY") return 429;
  if (code === "CAPTCHA_FAILED") return 403;
  if (code === "PAYLOAD_TOO_LARGE") return 413;
  // Everything below is a client-correctable validation failure. Listed
  // explicitly rather than swept up by the fallback so that adding a new
  // service error code surfaces here as a decision rather than defaulting
  // silently to 400.
  if (
    code === "VALIDATION" ||
    code === "UNKNOWN_FIELD" ||
    code === "REQUIRED_FIELD_MISSING" ||
    code === "IDENTIFIER_REQUIRED" ||
    code === "CONTENT_TYPE_NOT_IN_SPACE" ||
    code === "FIELD_NOT_IN_CONTENT_TYPE" ||
    code === "TYPE_MISMATCH" ||
    code === "RELATION_TARGET_NOT_FOUND"
  ) {
    return 400;
  }
  return 400;
}

function formRateLimitConfig(routeTag: string, max: number) {
  return {
    rateLimit: {
      max,
      timeWindow: "1 minute" as const,
      keyGenerator: (request: FastifyRequest): string => {
        const token = (request.params as { token?: string } | undefined)?.token ?? "";
        // clientAddress, not request.ip: on the production hosting platform
        // request.ip is an edge node shared by many visitors (spec 078 T020).
        return `${clientAddress(request)}:${token}:${routeTag}`;
      },
    },
  } as const;
}

export default async function baseFormViewsRoute(fastify: FastifyInstance) {
  // GET /forms/views/:token — load the public form schema.
  fastify.get<{ Params: { token: string } }>(
    "/forms/views/:token",
    { config: formRateLimitConfig("form-schema", 120) },
    async (request, reply) => {
      const result = await svc.loadFormByToken(fastify.prisma, request.params.token);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /forms/views/:token/submit — anonymous submission creates a record.
  // Tighter limit on the write path (~1 submission per two seconds). Per source,
  // not per form: a form linked from an announcement must still accept a crowd
  // arriving at once (FR-010).
  fastify.post<{ Params: { token: string }; Body: { values: Record<string, unknown>; captchaToken?: string } }>(
    "/forms/views/:token/submit",
    { config: formRateLimitConfig("form-submit", 30) },
    async (request, reply) => {
      const values = request.body?.values ?? {};
      const result = await svc.submitForm(
        fastify.prisma,
        request.params.token,
        values as Parameters<typeof svc.submitForm>[2],
        {
          redis: fastify.redis,
          captchaToken: request.body?.captchaToken,
          ip: clientAddress(request),
        },
      );
      if (isServiceError(result)) {
        // `details.fieldId` is what lets the client highlight the offending
        // field instead of re-rendering the form empty (SC-006).
        const fieldId = fieldIdOf(result);
        return reply
          .status(statusFor(result.error))
          .send(error(result.error, result.message, fieldId ? { fieldId } : undefined));
      }

      // 201 for a new entry, 200 for a revised or honeypot-discarded one.
      const status =
        result.data.outcome === "updated" || result.data.outcome === "discarded" ? 200 : 201;
      return reply
        .status(status)
        .send(
          success({
            ok: true,
            outcome: result.data.outcome,
            ...(result.data.recordId ? { recordId: result.data.recordId } : {}),
          }),
        );
    },
  );

  // GET /forms/views/:token/relations/:fieldId — token-scoped relation lookup
  // for the public form's relation pickers (058 US 10 / Decision 11).
  // 062: returns NOT_FOUND for space-owned forms — see the service.
  fastify.get<{
    Params: { token: string; fieldId: string };
    Querystring: { q?: string; limit?: string };
  }>(
    "/forms/views/:token/relations/:fieldId",
    { config: formRateLimitConfig("form-relations", 90) },
    async (request, reply) => {
      const result = await svc.searchRelations(
        fastify.prisma,
        request.params.token,
        request.params.fieldId,
        request.query.q ?? "",
        Math.min(50, Math.max(1, Number(request.query.limit ?? 20))),
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
