import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import * as prefService from "../services/user-preference.service.js";
import {
  readOptOutCategories,
  setOptOutCategories,
  unsubscribeByToken,
  unsubscribedPageUrlFor,
} from "../services/email/suppression.service.js";
import {
  ESSENTIAL_EMAIL_CATEGORIES,
  UpdateEmailPreferencesSchema,
} from "@axon/shared-types";

export default async function userPreferencesRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { key: string } }>(
    "/user-preferences/:key",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await prefService.getPreference(fastify.prisma, request.user.id, request.params.key);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.put<{ Params: { key: string }; Body: { value: unknown } }>(
    "/user-preferences/:key",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as { value?: unknown } | null;
      if (!body || !("value" in body)) return reply.status(400).send(error("VALIDATION_ERROR", "Body must contain { value }"));
      const result = await prefService.setPreference(fastify.prisma, request.user.id, request.params.key, body.value);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Email preferences (spec 078 phase 9, T155, R39) ────────

  fastify.get("/users/me/email-preferences", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const optOut = await readOptOutCategories(fastify.prisma, request.user.id);
    return reply.send(success({ optOut, alwaysOn: ESSENTIAL_EMAIL_CATEGORIES }));
  });

  fastify.put("/users/me/email-preferences", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    // A person's decision: assistant (ax_), internal and demo tokens are
    // refused, like the export and ownership-transfer routes.
    if (request.authKind !== "clerk") {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Sign in to the app to change email preferences; a token cannot do this."));
    }
    const parsed = UpdateEmailPreferencesSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(
        error(
          "VALIDATION_ERROR",
          "Body must be { optOut: EmailCategory[] }; billing and security cannot be opted out.",
        ),
      );
    }
    const optOut = await setOptOutCategories(fastify.prisma, request.user.id, parsed.data.optOut);
    return reply.send(success({ optOut, alwaysOn: ESSENTIAL_EMAIL_CATEGORIES }));
  });

  // GET /email/unsubscribe — PUBLIC. Mail scanners and preview panes follow
  // GET links, so this route CHANGES NOTHING: it only hands the same token
  // to the web confirmation page, where one click POSTs back. It never
  // verifies the token — its answer must not reveal whether one is valid.
  fastify.get<{ Querystring: { token?: string } }>(
    "/email/unsubscribe",
    async (request, reply) => {
      const token = request.query.token ?? "";
      return reply.redirect(unsubscribedPageUrlFor(token), 302);
    },
  );

  // POST /email/unsubscribe — PUBLIC, the one-click target
  // (List-Unsubscribe-Post). Idempotent: a valid token always answers the
  // same 200; an invalid one always 400. The token is the credential, so
  // the answer never reveals whether the user or address exists.
  fastify.post<{ Querystring: { token?: string }; Body: { token?: string } }>(
    "/email/unsubscribe",
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: "1 minute",
        },
      },
    },
    async (request, reply) => {
      const token = request.query.token ?? request.body?.token ?? "";
      const result = await unsubscribeByToken(fastify.prisma, token);
      if (!result.ok) {
        return reply.status(400).send(error("INVALID_TOKEN", "This unsubscribe link is not valid."));
      }
      return reply.send(success({ received: true }));
    },
  );
}
