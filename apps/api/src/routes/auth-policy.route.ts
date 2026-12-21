/**
 * Read and set a company's auth policy, with the counts that make `warn`
 * mode worth having — an admin flipping a switch should be able to see how
 * many people it is about to affect.
 *
 * This is also the spec's stated rollback path for a bad `enforce` policy
 * ("set mode to off for instant effect, no deploy"), which is why
 * policy-enforcement.plugin.ts exempts `/companies/:id/auth/*` for every
 * HTTP method — a locked-out admin must still be able to PUT here.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isPlanError, sendPlanError } from "../lib/service-result.js";
import { getPolicyReadout, upsertPolicy } from "../services/policy/auth-policy.service.js";

const PolicyModeSchema = z.enum(["off", "warn", "enforce"]);

const UpdateAuthPolicySchema = z.object({
  ssoMode: PolicyModeSchema.optional(),
  mfaMode: PolicyModeSchema.optional(),
});

function statusFor(code: string): number {
  if (code === "FORBIDDEN") return 403;
  return 400;
}

export default async function authPolicyRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { companyId: string } }>(
    "/companies/:companyId/auth/policy",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const r = await getPolicyReadout(fastify.prisma, request.params.companyId, request.user.id);
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
      return reply.send(success(r.data));
    },
  );

  fastify.put<{ Params: { companyId: string } }>(
    "/companies/:companyId/auth/policy",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const data = validate(UpdateAuthPolicySchema, request.body);
      const r = await upsertPolicy(fastify.prisma, request.params.companyId, request.user.id, data);
      if ("error" in r) {
        // Spec 078 (review) — an sso plan refusal answers 403 through the
        // standard plan envelope, never the generic 400 mapping.
        if (isPlanError(r)) return sendPlanError(reply, r);
        return reply.status(statusFor(r.error)).send(error(r.error, r.message));
      }
      return reply.send(success(r.data));
    },
  );
}
