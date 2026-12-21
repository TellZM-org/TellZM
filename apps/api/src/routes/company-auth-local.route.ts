/** Community edition: company admin actions for member sign-in (spec 081 local-auth-api). */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AuthTwoStepRequirementBodySchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { clientAddress } from "../lib/client-address.js";
import {
  adminCreatePasswordResetLink,
  adminResetMemberTwoStep,
  adminGetCompanySignInSettings,
  adminSetTwoStepRequirement,
  type AdminAuthError,
} from "../services/auth/admin-auth.service.js";

function statusFor(err: AdminAuthError): number {
  if (err.error === "NOT_FOUND") return 404;
  if (err.error === "FORBIDDEN") return 403;
  return 409;
}

function signedInAdmin<Params>(
  handler: (
    actor: { userId: string },
    request: FastifyRequest<{ Params: Params }>,
    reply: FastifyReply,
  ) => Promise<FastifyReply>,
) {
  return async (request: FastifyRequest<{ Params: Params }>, reply: FastifyReply): Promise<FastifyReply> => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (request.authKind !== "clerk") {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Only a person who is signed in to the app can do this."));
    }
    return handler({ userId: request.user.id }, request, reply);
  };
}

export default async function companyAuthLocalRoute(fastify: FastifyInstance) {
  const { prisma } = fastify;
  const ip = (request: FastifyRequest) => clientAddress(request);

  fastify.post<{ Params: { companyId: string; userId: string } }>(
    "/companies/:companyId/members/:userId/reset-password-link",
    signedInAdmin(async (actor, request, reply) => {
      const { companyId, userId: targetUserId } = request.params;
      const result = await adminCreatePasswordResetLink(prisma, {
        companyId,
        targetUserId,
        actorId: actor.userId,
        ipAddress: ip(request),
      });
      if ("error" in result) {
        return reply.status(statusFor(result)).send(error(result.error, result.message));
      }
      return reply.send(success({ resetUrl: result.resetUrl }));
    }),
  );

  fastify.post<{ Params: { companyId: string; userId: string } }>(
    "/companies/:companyId/members/:userId/reset-two-step",
    signedInAdmin(async (actor, request, reply) => {
      const { companyId, userId: targetUserId } = request.params;
      const result = await adminResetMemberTwoStep(prisma, {
        companyId,
        targetUserId,
        actorId: actor.userId,
        ipAddress: ip(request),
      });
      if ("error" in result) {
        return reply.status(statusFor(result)).send(error(result.error, result.message));
      }
      return reply.send(success({ reset: true }));
    }),
  );

  fastify.get<{ Params: { companyId: string } }>(
    "/companies/:companyId/sign-in-settings",
    signedInAdmin(async (actor, request, reply) => {
      const { companyId } = request.params;
      const result = await adminGetCompanySignInSettings(prisma, companyId, actor.userId);
      if ("error" in result) {
        return reply.status(statusFor(result)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    }),
  );

  fastify.put<{ Params: { companyId: string } }>(
    "/companies/:companyId/two-step-requirement",
    signedInAdmin(async (actor, request, reply) => {
      const { companyId } = request.params;
      const { required } = validate(AuthTwoStepRequirementBodySchema, request.body);
      const result = await adminSetTwoStepRequirement(prisma, {
        companyId,
        required,
        actorId: actor.userId,
        ipAddress: ip(request),
      });
      if ("error" in result) {
        return reply.status(statusFor(result)).send(error(result.error, result.message));
      }
      return reply.send(success({ required: result.required }));
    }),
  );
}
