/**
 * DELETE /users/me — account closure (spec 078 T129, R30).
 *
 * Self-service only: the caller's own account, confirmed by typing their
 * email. Refused with 409 SOLE_OWNER (blocking companies in `details`)
 * while they are the only owner of a company other people still belong to
 * or that carries a live subscription. The heavy lifting lives in
 * account-closure.service.ts.
 */
import type { FastifyInstance } from "fastify";
import { CloseAccountSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { closeAccount } from "../services/account/account-closure.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "SOLE_OWNER" || code === "LAST_ADMIN") return 409;
  if (code === "CLERK_ERROR") return 502;
  return 400;
}

export default async function accountRoute(fastify: FastifyInstance) {
  fastify.delete("/users/me", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    // Only a person signed in to the app may close their account. Assistant,
    // demo and service tokens all carry a user too (authKind "machine"), and
    // while ASSISTANT_TOKEN_REST=allow is set an assistant token reaches
    // ordinary routes: an agent must not be able to close its owner's account.
    if (request.authKind !== "clerk") {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Sign in to the app to close your account; a token cannot do this."));
    }
    const data = validate(CloseAccountSchema, request.body);
    const r = await closeAccount(fastify.prisma, request.user.id, data, { redis: fastify.redis });
    if ("error" in r) {
      const details = "details" in r ? r.details : undefined;
      return reply.status(statusFor(r.error)).send(error(r.error, r.message, details));
    }
    return reply.send(success(r.data));
  });
}
