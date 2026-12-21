/** Community edition: accept an invitation without an existing sign-in (spec 081 local-auth-api). */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AuthAcceptInviteWithPasswordBodySchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { clientAddress } from "../lib/client-address.js";
import { refuse } from "../lib/auth-refusal-reply.js";
import { readSessionCookie, refuseOtherOrigin, setSessionCookie } from "../lib/auth-cookie.js";
import { PasswordVerifyBusyError } from "../services/auth/errors.js";
import { BUSY, type AuthRefusal } from "../services/auth/refusals.js";
import {
  acceptInviteWithPassword,
  type InviteError,
  type InviteServiceError,
} from "../services/invite.service.js";

const STATUS: Partial<Record<InviteError, number>> = {
  NOT_FOUND: 404,
  INVITE_EXPIRED: 410,
  INVITE_USED: 410,
  INVITE_ACCOUNT_EXISTS: 409,
  INVITE_SIGNED_IN_AS_OTHER: 409,
};

function isInviteError(result: InviteServiceError | AuthRefusal): result is InviteServiceError {
  return !result.error.startsWith("AUTH_");
}

export default async function inviteLocalRoute(fastify: FastifyInstance) {
  const { prisma, redis } = fastify;

  fastify.post<{ Params: { token: string } }>(
    "/invites/:token/accept-with-password",
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: "1 minute",
          keyGenerator: (request: FastifyRequest): string =>
            `invite-accept:${clientAddress(request)}`,
        },
      },
    },
    async (request, reply) => {
      void reply.header("Cache-Control", "no-store");
      const originRefusal = refuseOtherOrigin(request);
      if (originRefusal) {
        return reply.status(originRefusal.status).send(error(originRefusal.code, originRefusal.message));
      }
      const body = validate(AuthAcceptInviteWithPasswordBodySchema, request.body);
      try {
        const result = await acceptInviteWithPassword(prisma, redis, {
          token: request.params.token,
          name: body.name,
          password: body.password,
          sessionCookie: readSessionCookie(request),
          ipAddress: clientAddress(request),
          userAgent: request.headers["user-agent"] ?? null,
        });
        if ("error" in result) {
          if (!isInviteError(result)) return refuse(reply, result);
          return reply.status(STATUS[result.error] ?? 400).send(error(result.error, result.message));
        }
        setSessionCookie(reply, result.sessionToken);
        return reply.send(
          success({ signedIn: true, inviteType: result.inviteType, slug: result.slug }),
        );
      } catch (err) {
        if (err instanceof PasswordVerifyBusyError) return refuse(reply, BUSY);
        throw err;
      }
    },
  );
}
