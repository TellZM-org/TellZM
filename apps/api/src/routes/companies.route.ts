import type { FastifyInstance } from "fastify";
import {
  ACCESS_LOSS,
  AddCompanyMemberSchema,
  CompanyInviteSchema,
  ConfirmLeavingSchema,
  DeleteCompanySchema,
  LEAVES_WORKSPACES,
  UpdateCompanyMemberSchema,
  UpdateCompanySchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import * as companies from "../services/company.service.js";
import * as members from "../services/company-member.service.js";
import * as inviteService from "../services/invite.service.js";
import { deleteCompany } from "../services/account/account-closure.service.js";
import { queueEmailJob } from "../services/mail/queue.js";
import { isPlanError, sendPlanError } from "../lib/service-result.js";
import { appUrl } from "../lib/public-urls.js";
import { clientAddress } from "../lib/client-address.js";
import { exposeInviteUrlForEdition } from "../lib/invite-public-url.js";
import { recordInvitationLinkCreated } from "../lib/invitation-link-audit.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "CONFLICT" || code === "SLUG_CONFLICT" || code === "LAST_OWNER") return 409;
  if (code === "SEAT_CHARGE_CONFIRMATION_REQUIRED") return 409;
  if (code === "SUBSCRIPTION_ACTIVE" || code === LEAVES_WORKSPACES || code === ACCESS_LOSS) return 409;
  return 400;
}

export default async function companiesRoute(fastify: FastifyInstance) {
  fastify.get("/companies", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const r = await companies.listMyCompanies(fastify.prisma, request.user.id);
    return reply.send(success(r.data));
  });

  fastify.get<{ Params: { companyId: string } }>(
    "/companies/:companyId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const r = await companies.getCompany(fastify.prisma, request.params.companyId, request.user.id);
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
      return reply.send(success(r.data));
    },
  );

  fastify.patch<{ Params: { companyId: string } }>(
    "/companies/:companyId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateCompanySchema, request.body);
      const r = await companies.updateCompany(fastify.prisma, request.params.companyId, data, request.user.id);
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
      return reply.send(success(r.data));
    },
  );

  fastify.get<{ Params: { companyId: string } }>(
    "/companies/:companyId/members",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const r = await members.listMembers(fastify.prisma, request.params.companyId, request.user.id);
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
      return reply.send(success(r.data));
    },
  );

  // POST /companies/:companyId/members — invite an existing account by user
  // id (spec 078 T238: the direct add is gone; the person accepts before
  // joining). Same lifecycle as the email invite below: a pending row, a
  // tokened email link, and the T229 seat-charge confirmation on the same
  // path. The token lives ONLY in the email link — never in the response.
  fastify.post<{ Params: { companyId: string } }>(
    "/companies/:companyId/members",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(AddCompanyMemberSchema, request.body);
      const r = await members.addMember(fastify.prisma, request.params.companyId, data, request.user.id);
      if (isPlanError(r)) return sendPlanError(reply, r);
      if ("error" in r) {
        // SEAT_CHARGE_CONFIRMATION_REQUIRED carries the cost details the
        // client re-sends the add with (contracts/api-changes.md, story 2).
        const details = "details" in r ? r.details : undefined;
        return reply.status(statusFor(r.error)).send(error(r.error, r.message, details));
      }

      // Email is best-effort (same as the invite route): the membership row
      // is the invite.
      let emailQueued = false;
      try {
        const company = await fastify.prisma.company.findUnique({
          where: { id: request.params.companyId },
          select: { name: true },
        });
        if (company) {
          const appOrigin = appUrl();
          emailQueued = await queueEmailJob(
            "send-email",
            {
              type: "company_invite",
              to: r.data.member.user.email,
              inviterName: request.user.name ?? request.user.email ?? "A teammate",
              companyName: company.name,
              joinUrl: `${appOrigin}/invite/${r.data.token}`,
            },
            { removeOnComplete: 100, removeOnFail: 100, attempts: 3, backoff: { type: "exponential", delay: 5_000 } },
          );
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[company-add-member] failed to enqueue invite email:", e);
      }

      const inviteUrl = exposeInviteUrlForEdition(r.data.token);
      if (inviteUrl && request.user) {
        await recordInvitationLinkCreated(fastify.prisma, {
          actorId: request.user.id,
          subjectUserId: r.data.member.userId,
          ipAddress: clientAddress(request),
        });
      }
      return reply.status(201).send(
        success({ member: r.data.member, pending: r.data.pending, emailQueued, ...(inviteUrl ? { inviteUrl } : {}) }),
      );
    },
  );

  fastify.patch<{ Params: { companyId: string; userId: string } }>(
    "/companies/:companyId/members/:userId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateCompanyMemberSchema, request.body);
      const r = await members.updateMember(
        fastify.prisma,
        request.params.companyId,
        request.params.userId,
        data,
        request.user.id,
        fastify.redis,
      );
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message, "details" in r ? r.details : undefined));
      return reply.send(success(r.data));
    },
  );

  fastify.delete<{ Params: { companyId: string; userId: string } }>(
    "/companies/:companyId/members/:userId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const r = await members.removeMember(
        fastify.prisma,
        request.params.companyId,
        request.params.userId,
        request.user.id,
        fastify.redis,
        validate(ConfirmLeavingSchema, request.query),
      );
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message, "details" in r ? r.details : undefined));
      return reply.send(success(r.data));
    },
  );

  // POST /companies/:companyId/invite — bring someone in by email address.
  // addMember needs an existing userId, which cannot reach anyone who has not
  // signed up yet; this mirrors the workspace invite flow.
  fastify.post<{ Params: { companyId: string } }>(
    "/companies/:companyId/invite",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CompanyInviteSchema, request.body);
      // Normalised here too: the enqueue write must match what the service stored.
      const email = inviteService.normalizeInviteEmail(data.email);

      const r = await members.inviteMember(
        fastify.prisma,
        request.params.companyId,
        data,
        request.user.id,
      );
      if (isPlanError(r)) return sendPlanError(reply, r);
      if ("error" in r) {
        // SEAT_CHARGE_CONFIRMATION_REQUIRED carries the cost details the
        // client re-sends the invite with (contracts/api-changes.md, story 2).
        const details = "details" in r ? r.details : undefined;
        return reply.status(statusFor(r.error)).send(error(r.error, r.message, details));
      }

      // Email is best-effort: the membership row is the invite. Failing the
      // request because a queue hiccuped would leave the member created but
      // the caller believing nothing happened. The token lives ONLY in the
      // email link (spec 078 T143) — never in the API response below.
      let emailQueued = false;
      try {
        const company = await fastify.prisma.company.findUnique({
          where: { id: request.params.companyId },
          select: { name: true, slug: true },
        });
        if (company) {
          const appOrigin = appUrl();
          emailQueued = await queueEmailJob(
            "send-email",
            {
              type: "company_invite",
              to: email,
              inviterName: request.user.name ?? request.user.email ?? "A teammate",
              companyName: company.name,
              joinUrl: `${appOrigin}/invite/${r.data.token}`,
            },
            { removeOnComplete: 100, removeOnFail: 100, attempts: 3, backoff: { type: "exponential", delay: 5_000 } },
          );
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[company-invite] failed to enqueue email:", e);
      }

      const inviteUrl = exposeInviteUrlForEdition(r.data.token);
      if (inviteUrl) {
        await recordInvitationLinkCreated(fastify.prisma, {
          actorId: request.user.id,
          subjectUserId: r.data.member.userId,
          ipAddress: clientAddress(request),
        });
      }
      return reply.status(201).send(
        success({ member: r.data.member, pending: r.data.pending, emailQueued, ...(inviteUrl ? { inviteUrl } : {}) }),
      );
    },
  );

  // POST /companies/:companyId/members/:userId/resend-invite — re-send a
  // pending company invite (spec 078 phase 8). Same permission as inviting;
  // a resend issues a NEW token (the old link dies) and moves the expiry 14
  // days out; at most 3 a day per target.
  fastify.post<{ Params: { companyId: string; userId: string } }>(
    "/companies/:companyId/members/:userId/resend-invite",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { companyId, userId } = request.params;

      // Permission and the pending check run in the service BEFORE the daily
      // allowance is counted, so a caller who may not resend cannot use up
      // the target's three resends.
      const limitKey = `rl:invite-resend:co:${companyId}:${userId}`;
      const resent = await inviteService.resendCompanyInvite(
        fastify.prisma,
        companyId,
        userId,
        request.user.id,
        {
          withinDailyAllowance: async () => {
            const sent = await fastify.redis.incr(limitKey);
            if (sent === 1) await fastify.redis.expire(limitKey, 24 * 60 * 60);
            return sent <= 3;
          },
        },
      );
      if ("error" in resent) {
        const status =
          resent.error === "NOT_FOUND"
            ? 404
            : resent.error === "FORBIDDEN"
              ? 403
              : resent.error === "RATE_LIMIT_EXCEEDED"
                ? 429
                : 400;
        return reply.status(status).send(error(resent.error, resent.message));
      }

      let emailQueued = false;
      try {
        const company = await fastify.prisma.company.findUnique({
          where: { id: companyId },
          select: { name: true, slug: true },
        });
        if (company) {
          const appOrigin = appUrl();
          emailQueued = await queueEmailJob(
            "send-email",
            {
              type: "company_invite",
              to: resent.email,
              inviterName: request.user.name ?? request.user.email ?? "A teammate",
              companyName: company.name,
              joinUrl: `${appOrigin}/invite/${resent.token}`,
            },
            { removeOnComplete: 100, removeOnFail: 100, attempts: 3, backoff: { type: "exponential", delay: 5_000 } },
          );
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[company-invite] failed to enqueue resend email:", e);
        return reply.status(500).send(error("INTERNAL", "Could not queue the invite email"));
      }

      const inviteUrl = exposeInviteUrlForEdition(resent.token);
      if (inviteUrl) {
        await recordInvitationLinkCreated(fastify.prisma, {
          actorId: request.user!.id,
          subjectUserId: userId,
          ipAddress: clientAddress(request),
        });
      }
      return reply.send(
        success({ ok: true, email: resent.email, emailQueued, ...(inviteUrl ? { inviteUrl } : {}) }),
      );
    },
  );

  // DELETE /companies/:companyId — the owner deletes the company and its
  // workspaces (soft, 30-day purge window). Confirmed by typing the slug;
  // refused with SUBSCRIPTION_ACTIVE while a subscription is live.
  fastify.delete<{ Params: { companyId: string } }>(
    "/companies/:companyId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // A signed-in person only — never an assistant, demo or service token
      // (see DELETE /users/me in account.route.ts).
      if (request.authKind !== "clerk") {
        return reply
          .status(403)
          .send(error("FORBIDDEN", "Sign in to the app to delete a company; a token cannot do this."));
      }
      const data = validate(DeleteCompanySchema, request.body);
      const r = await deleteCompany(
        fastify.prisma,
        request.params.companyId,
        request.user.id,
        data,
      );
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message));
      return reply.send(success(r.data));
    },
  );

  // POST /companies/:companyId/leave — the caller removes themselves.
  // Deliberately no admin gate: removeMember requires ADMIN/OWNER, which left
  // an ordinary member with no way out at all. Gating this the same way would
  // reproduce exactly the gap it exists to close.
  fastify.post<{ Params: { companyId: string } }>(
    "/companies/:companyId/leave",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const r = await members.leaveCompany(
        fastify.prisma,
        request.params.companyId,
        request.user.id,
        validate(ConfirmLeavingSchema, request.body ?? {}),
      );
      if ("error" in r) return reply.status(statusFor(r.error)).send(error(r.error, r.message, "details" in r ? r.details : undefined));
      return reply.send(success(r.data));
    },
  );
}
