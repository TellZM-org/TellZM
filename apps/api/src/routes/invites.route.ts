/**
 * Invite routes (spec 078 T143, contracts/api-changes.md — the three
 * `/invites/:token` rows).
 *
 *   GET  /invites/:token          — PUBLIC. Rate-limited 20/min per visitor
 *                                   address. Returns the workspace or company
 *                                   name, the inviter name when known (null
 *                                   until invites record who sent them), the
 *                                   invitee email MASKED, and the expiry.
 *                                   404 unknown; 410 expired/used. The
 *                                   response must not let a caller tell which
 *                                   emails have accounts, so it is identical
 *                                   for placeholders and real users.
 *   POST /invites/:token/accept   — signed-in PERSON only (authKind "clerk"):
 *                                   an assistant, internal or demo token gets
 *                                   403. The caller's email must equal the
 *                                   invite's email compared in lower case.
 *   POST /invites/:token/decline  — same guard and email rule.
 *
 * No business logic here — everything delegates to invite.service.ts. The
 * token never appears in any response body.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { success, error } from "../lib/response.js";
import { clientAddress } from "../lib/client-address.js";
import {
  acceptInvite,
  declineInvite,
  getInvitePreview,
  type InviteError,
} from "../services/invite.service.js";

function statusFor(code: InviteError): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "INVITE_EXPIRED" || code === "INVITE_USED") return 410;
  if (code === "INVITE_EMAIL_MISMATCH" || code === "FORBIDDEN") return 403;
  if (code === "RATE_LIMIT_EXCEEDED") return 429;
  return 400;
}

export default async function invitesRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { token: string } }>(
    "/invites/:token",
    {
      // Spec 078 T143: 20 lookups a minute per visitor address. The key is
      // clientAddress(), not request.ip — on production request.ip is an edge
      // node shared by many visitors (see lib/client-address.ts).
      config: {
        rateLimit: {
          max: 20,
          timeWindow: "1 minute",
          keyGenerator: (request: FastifyRequest): string =>
            `invite-lookup:${clientAddress(request)}`,
        },
      },
    },
    async (request, reply) => {
      const result = await getInvitePreview(fastify.prisma, request.params.token);
      if ("error" in result) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.preview));
    },
  );

  fastify.post<{ Params: { token: string } }>("/invites/:token/accept", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    // A person's decision — assistant, internal and demo tokens are refused.
    if (request.authKind !== "clerk") {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Sign in to the app to accept an invitation; a token cannot do this."));
    }
    const result = await acceptInvite(fastify.prisma, request.params.token, {
      id: request.user.id,
      email: request.user.email,
    });
    if ("error" in result) {
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    }
    return reply.send(success(result));
  });

  fastify.post<{ Params: { token: string } }>("/invites/:token/decline", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (request.authKind !== "clerk") {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Sign in to the app to decline an invitation; a token cannot do this."));
    }
    const result = await declineInvite(fastify.prisma, request.params.token, {
      id: request.user.id,
      email: request.user.email,
    });
    if ("error" in result) {
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    }
    return reply.send(success(result));
  });
}
