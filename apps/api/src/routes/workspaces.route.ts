import type { FastifyInstance } from "fastify";
import {
  CreateWorkspaceSchema,
  UpdateWorkspaceSchema,
  MemberProfilePatchSchema,
  WorkspaceInviteSchema,
  ReactivateMemberSchema,
  TransferWorkspaceOwnershipSchema,
  ConfirmAccessLossSchema,
  IDENTITY_NOT_EDITABLE,
  SEAT_CHARGE_CONFIRMATION_REQUIRED,
  INVITE_NEEDS_ADMIN,
} from "@axon/shared-types";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { appUrl } from "../lib/public-urls.js";
import { clientAddress } from "../lib/client-address.js";
import {
  assertWorkspaceInviteDeliverable,
  resolveWorkspaceInviteUrlForResponse,
} from "../services/workspace-invite-delivery.service.js";
import { recordInvitationLinkCreated } from "../lib/invitation-link-audit.js";
import { isAccessLoss } from "../services/project-access/index.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { requireCapability } from "../lib/require-capability.js";
import * as workspaceService from "../services/workspace.service.js";
import * as inviteService from "../services/invite.service.js";
import { refuseStrongerPerson } from "../services/role-limits.js";
import { updateMemberProfile } from "../services/member-profile.service.js";
import { queueEmailJob } from "../services/mail/queue.js";
import { endWorkspaces } from "../services/access-cutoff.service.js";
import { notifyOwnerLeft } from "../services/workflow/owner-left.service.js";
import { storedFileAddressSchema } from "@axon/shared-types";

const UpdateProfileSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  avatarUrl: storedFileAddressSchema.optional().nullable(),
  timezone: z.string().max(100).optional(),
  workingDays: z.array(z.number().int().min(0).max(6)).optional(),
});

export default async function workspacesRoute(fastify: FastifyInstance) {
  // ─── USER PROFILE ─────────────────────────────────────────

  // GET /users/me
  fastify.get("/users/me", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    return reply.send(success(request.user));
  });

  // PATCH /users/me
  fastify.patch("/users/me", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateProfileSchema, request.body);
    const updated = await fastify.prisma.user.update({
      where: { id: request.user.id },
      data,
    });

    // Invalidate Redis cache
    await fastify.redis.del(`user:${request.user.clerkId}`);

    return reply.send(success(updated));
  });

  // ─── WORKSPACES ────────────────────────────────────────────

  // GET /workspaces?excludePersonal=true
  // Feature 060 — the OAuth consent page calls with excludePersonal=true so
  // personal workspaces don't appear in the picker by default.
  fastify.get<{ Querystring: { excludePersonal?: string } }>("/workspaces", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const all = await workspaceService.listUserWorkspaces(fastify.prisma, request.user.id);
    const excludePersonal = request.query.excludePersonal === "true";
    const filtered = excludePersonal ? all.filter((w) => !w.isPersonal) : all;
    return reply.send(success(filtered));
  });

  // GET /workspaces/check-slug?slug=foo — cheap availability check used by the onboarding wizard
  fastify.get<{ Querystring: { slug?: string } }>(
    "/workspaces/check-slug",
    async (request, reply) => {
      const raw = (request.query.slug ?? "").trim().toLowerCase();
      if (!raw) {
        return reply.send(
          success({ slug: "", available: false, reason: "empty" as const }),
        );
      }
      if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/.test(raw)) {
        return reply.send(
          success({
            slug: raw,
            available: false,
            reason: "invalid" as const,
          }),
        );
      }
      if (raw.length < 2 || raw.length > 40) {
        return reply.send(
          success({
            slug: raw,
            available: false,
            reason: "length" as const,
          }),
        );
      }
      // Workspace.slug is no longer globally unique (it's @@unique per
      // Company). For this check we still want "is this slug taken anywhere"
      // — same as before. Uses findFirst since the global unique no longer
      // exists.
      const existing = await fastify.prisma.workspace.findFirst({
        where: { slug: raw },
        select: { id: true },
      });
      return reply.send(
        success({
          slug: raw,
          available: !existing,
          reason: existing ? ("taken" as const) : null,
        }),
      );
    },
  );

  // POST /workspaces
  fastify.post("/workspaces", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    // Feature 060: demo users are confined to their sandbox workspace. They
    // must not be able to mint additional workspaces (regular or demo).
    if ((request.user as { isDemoUser?: boolean }).isDemoUser) {
      return reply.status(403).send(error("DEMO_FORBIDDEN", "Demo accounts cannot create additional workspaces. Sign up to keep your work."));
    }

    const data = validate(CreateWorkspaceSchema, request.body);
    const result = await workspaceService.createWorkspace(fastify.prisma, request.user.id, data);

    if (isPlanError(result)) return sendPlanError(reply, result);
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : result.error === "CONFLICT" ? 409 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // GET /workspaces/:workspaceId
  fastify.get<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const workspace = await workspaceService.getWorkspace(fastify.prisma, request.params.workspaceId, request.user.id);
    if (!workspace) return reply.status(404).send(error("NOT_FOUND", "Workspace not found"));

    return reply.send(success(workspace));
  });

  // PATCH /workspaces/:workspaceId
  fastify.patch<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId", { preHandler: [requireCapability("access_settings")] }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateWorkspaceSchema, request.body);

    // Guard: block renaming personal workspaces
    if (data.name || data.slug) {
      const ws = await fastify.prisma.workspace.findUnique({ where: { id: request.params.workspaceId }, select: { isPersonal: true } });
      if (ws?.isPersonal) {
        return reply.status(403).send(error("FORBIDDEN", "Cannot rename personal workspace"));
      }
    }

    const result = await workspaceService.updateWorkspace(fastify.prisma, request.params.workspaceId, request.user.id, data);

    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : result.error === "CONFLICT" ? 409 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // DELETE /workspaces/:workspaceId — soft delete (owner only, with slug
  // confirmation). The workspace is hidden from lookups; child records are
  // left in place so the action is reversible from the DB level.
  fastify.delete<{
    Params: { workspaceId: string };
    Body: { confirmSlug?: string };
  }>("/workspaces/:workspaceId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const ws = await fastify.prisma.workspace.findUnique({
      where: { id: request.params.workspaceId },
      select: { id: true, slug: true, isPersonal: true, deletedAt: true },
    });
    if (!ws || ws.deletedAt) return reply.status(404).send(error("NOT_FOUND", "Workspace not found"));

    // Spec 078 T216: check active membership BEFORE isPersonal/role checks so
    // an outsider probing a foreign workspace (including a personal one) gets
    // the exact same 404 body as a missing workspace.
    const member = await fastify.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: ws.id, userId: request.user.id },
        isActive: true,
        workspace: { deletedAt: null },
        user: { deletedAt: null },
      },
    });
    if (!member) {
      return reply.status(404).send(error("NOT_FOUND", "Workspace not found"));
    }
    if (ws.isPersonal) {
      return reply.status(403).send(error("FORBIDDEN", "Personal workspaces cannot be deleted"));
    }
    if (member.role !== "OWNER") {
      return reply.status(403).send(error("FORBIDDEN", "Only the workspace owner can delete it"));
    }

    const body = request.body ?? {};
    if (body.confirmSlug !== ws.slug) {
      return reply.status(400).send(error("CONFIRMATION_REQUIRED", "confirmSlug must match the workspace slug"));
    }

    await fastify.prisma.workspace.update({
      where: { id: ws.id },
      data: { deletedAt: new Date(), deletedById: request.user.id },
    });
    void endWorkspaces([ws.id]);
    return reply.send(success({ deleted: true }));
  });

  // PATCH /workspaces/:workspaceId/members/:userId/profile — admin edits a member's profile
  fastify.patch<{ Params: { workspaceId: string; userId: string } }>(
    "/workspaces/:workspaceId/members/:userId/profile",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(MemberProfilePatchSchema, request.body ?? {});
      const result = await updateMemberProfile(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        targetUserId: request.params.userId,
        actorUserId: request.user.id,
        patch: body,
        // Spec 078 T205 — a rename must invalidate the cached user row.
        redis: fastify.redis,
      });
      if (isServiceError(result)) {
        const status =
          result.error === "FORBIDDEN" ? 403 :
          result.error === IDENTITY_NOT_EDITABLE ? 403 :
          result.error === "NOT_FOUND" ? 404 :
          result.error === "VALIDATION" ? 400 :
          result.error === "BAD_REQUEST" ? 400 :
          result.error === "CLERK_ERROR" ? 502 : 500;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/members
  fastify.get<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId/members", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await workspaceService.listMembers(fastify.prisma, request.params.workspaceId, request.user.id);
    if (isServiceError(result)) {
      return reply.status(403).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /workspaces/:workspaceId/invite
  fastify.post<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId/invite", { preHandler: [requireCapability("invite_members")] }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const { workspaceId } = request.params;

    // Guard: block invites to personal workspaces
    const ws = await fastify.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { isPersonal: true } });
    if (ws?.isPersonal) {
      return reply.status(403).send(error("FORBIDDEN", "Cannot add members to personal workspace"));
    }

    const data = validate(WorkspaceInviteSchema, request.body);

    // Check requester is admin/owner
    const requesterMember = await fastify.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId: request.user.id },
        isActive: true,
        workspace: { deletedAt: null },
      },
    });
    if (!requesterMember || (requesterMember.role !== "OWNER" && requesterMember.role !== "ADMIN")) {
      return reply.status(403).send(error("FORBIDDEN", "Only admins and owners can invite members"));
    }

    const inviteResult = await workspaceService.inviteWorkspaceMember(
      fastify.prisma,
      workspaceId,
      data,
      request.user.id,
    );
    if (isPlanError(inviteResult)) {
      return sendPlanError(reply, inviteResult);
    }
    if (isServiceError(inviteResult)) {
      const status =
        inviteResult.error === "CONFLICT"
          ? 409
          : inviteResult.error === "FORBIDDEN"
            ? 403
            : inviteResult.error === INVITE_NEEDS_ADMIN
              ? 403
              : inviteResult.error === SEAT_CHARGE_CONFIRMATION_REQUIRED
                ? 409
                : inviteResult.error === "NOT_FOUND"
                  ? 404
                  : 400;
      // SEAT_CHARGE_CONFIRMATION_REQUIRED carries the cost details the client
      // re-sends the invite with (contracts/api-changes.md, story 2).
      const details = "details" in inviteResult ? inviteResult.details : undefined;
      return reply.status(status).send(error(inviteResult.error, inviteResult.message, details));
    }
    const { member, token } = inviteResult.data;

    // Enqueue invitation email. The token lives ONLY in the email link
    // (spec 078 T143) — never in the API response below.
    let emailQueued = false;
    try {
      const workspace = await fastify.prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { name: true, slug: true },
      });
      if (workspace) {
        const appOrigin = appUrl();
        const inviterName =
          request.user.name ?? request.user.email ?? "A teammate";
        emailQueued = await queueEmailJob(
          "send-email",
          {
            type: "workspace_invite",
            to: inviteService.normalizeInviteEmail(data.email),
            inviterName,
            workspaceName: workspace.name,
            joinUrl: `${appOrigin}/invite/${token}`,
          },
          {
            removeOnComplete: 100,
            removeOnFail: 100,
            attempts: 3,
            backoff: { type: "exponential", delay: 5_000 },
          },
        );
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[invite] failed to enqueue email:", e);
      // Don't fail the invite itself — the member row is created regardless
    }

    const inviteUrl = await resolveWorkspaceInviteUrlForResponse(fastify.prisma, {
      workspaceId,
      inviterUserId: request.user.id,
      inviteeUserId: member.user.id,
      token,
    });
    if (inviteUrl) {
      await recordInvitationLinkCreated(fastify.prisma, {
        actorId: request.user.id,
        subjectUserId: member.user.id,
        ipAddress: clientAddress(request),
      });
    }
    return reply.status(201).send(success({ ...member, emailQueued, ...(inviteUrl ? { inviteUrl } : {}) }));
  });

  // POST /workspaces/:workspaceId/transfer-ownership — the current OWNER
  // hands the workspace to an active member (spec 078 phase 8, R35). A
  // person's decision, like the export routes: assistant / internal / demo
  // tokens are refused. Guarding and the swap live in the service.
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/transfer-ownership",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (request.authKind !== "clerk") {
        return reply
          .status(403)
          .send(error("FORBIDDEN", "Sign in to the app to transfer ownership; a token cannot do this."));
      }
      const data = validate(TransferWorkspaceOwnershipSchema, request.body);
      const result = await workspaceService.transferWorkspaceOwnership(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        data.userId,
        validate(ConfirmAccessLossSchema, request.body).confirmAccessLoss,
      );
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if ("error" in result) {
        const status =
          result.error === "NOT_FOUND" ? 404 :
          result.error === "FORBIDDEN" ? 403 :
          result.error === "CONFLICT" ? 409 :
          result.error === "SELF_ACTION" ? 400 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Member management ───────────────────────────────────

  // Helper: ensure the request user is an owner/admin of the workspace, and may do this with the member in the path:
  // not with somebody who has more rights, and with an owner only as an owner (spec 088).
  async function requireAdmin(
    workspaceId: string,
    userId: string,
    memberId: string,
  ): Promise<{ ok: true; role: "OWNER" | "ADMIN" } | { ok: false; status: number; code: string; message: string }> {
    const member = await fastify.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
    });
    if (!member) {
      return { ok: false, status: 404, code: "NOT_FOUND", message: "Workspace not found" };
    }
    if (member.role !== "OWNER" && member.role !== "ADMIN") {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "Only admins and owners can manage members",
      };
    }
    const target = await fastify.prisma.workspaceMember.findFirst({
      where: { id: memberId, workspaceId },
      select: { role: true, roleId: true, userId: true },
    });
    const refused = target && (await refuseStrongerPerson(fastify.prisma, { workspaceId, actorId: userId }, target));
    if (refused) return { ok: false, status: 403, code: refused.error, message: refused.message };
    return { ok: true, role: member.role };
  }

  // POST /workspaces/:workspaceId/members/:memberId/resend-invite
  // Spec 078 phase 8: a resend issues a NEW token (the old link dies) and
  // moves the expiry 14 days out. At most 3 a day per target (Redis).
  fastify.post<{ Params: { workspaceId: string; memberId: string } }>(
    "/workspaces/:workspaceId/members/:memberId/resend-invite",
    { preHandler: [requireCapability("manage_members")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, memberId } = request.params;
      const gate = await requireAdmin(workspaceId, request.user.id, memberId);
      if (!gate.ok) return reply.status(gate.status).send(error(gate.code, gate.message));

      // At most 3 resends a day per target invite.
      const limitKey = `rl:invite-resend:ws:${memberId}`;
      const sent = await fastify.redis.incr(limitKey);
      if (sent === 1) {
        await fastify.redis.expire(limitKey, 24 * 60 * 60);
      }
      if (sent > 3) {
        return reply
          .status(429)
          .send(error("RATE_LIMIT_EXCEEDED", "This invite has been resent too many times today."));
      }

      const pendingMember = await fastify.prisma.workspaceMember.findFirst({
        where: { id: memberId, workspaceId },
        select: { user: { select: { id: true, clerkId: true } } },
      });
      if (!pendingMember) {
        return reply.status(404).send(error("NOT_FOUND", "Member not found"));
      }
      const delivery = await assertWorkspaceInviteDeliverable(fastify.prisma, {
        workspaceId,
        inviterUserId: request.user.id,
        invitee: { clerkId: pendingMember.user.clerkId },
      });
      if (delivery) {
        return reply.status(403).send(error(delivery.error, delivery.message));
      }

      const resent = await inviteService.resendWorkspaceInvite(fastify.prisma, workspaceId, memberId);
      if ("error" in resent) {
        const status = resent.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(resent.error, resent.message));
      }

      const workspace = await fastify.prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { name: true, slug: true },
      });
      if (!workspace) return reply.status(404).send(error("NOT_FOUND", "Workspace not found"));

      const appOrigin = appUrl();
      const inviterName = request.user.name ?? request.user.email ?? "A teammate";
      let emailQueued: boolean;
      try {
        emailQueued = await queueEmailJob(
          "send-email",
          {
            type: "workspace_invite",
            to: resent.email,
            inviterName,
            workspaceName: workspace.name,
            // The token lives ONLY in the email link (spec 078 T143).
            joinUrl: `${appOrigin}/invite/${resent.token}`,
          },
          {
            removeOnComplete: 100,
            removeOnFail: 100,
            attempts: 3,
            backoff: { type: "exponential", delay: 5_000 },
          },
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[resend-invite] failed to enqueue:", e);
        return reply.status(500).send(error("INTERNAL", "Could not queue the invite email"));
      }

      const inviteUrl = await resolveWorkspaceInviteUrlForResponse(fastify.prisma, {
        workspaceId,
        inviterUserId: request.user.id,
        inviteeUserId: pendingMember.user.id,
        token: resent.token,
      });
      if (inviteUrl) {
        await recordInvitationLinkCreated(fastify.prisma, {
          actorId: request.user.id,
          subjectUserId: pendingMember.user.id,
          ipAddress: clientAddress(request),
        });
      }
      return reply.send(
        success({ ok: true, email: resent.email, emailQueued, ...(inviteUrl ? { inviteUrl } : {}) }),
      );
    },
  );

  // DELETE /workspaces/:workspaceId/members/:memberId/invite — withdraw a pending invite
  // Spec 078 phase 8: the row is removed, the token dies with it, an
  // orphaned placeholder user is removed and seats are re-synced. Works for
  // BOTH kinds of pending invite (placeholder rows and inactive existing users).
  fastify.delete<{ Params: { workspaceId: string; memberId: string } }>(
    "/workspaces/:workspaceId/members/:memberId/invite",
    { preHandler: [requireCapability("manage_members")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, memberId } = request.params;
      const gate = await requireAdmin(workspaceId, request.user.id, memberId);
      if (!gate.ok) return reply.status(gate.status).send(error(gate.code, gate.message));

      const withdrawn = await inviteService.withdrawWorkspaceInvite(fastify.prisma, workspaceId, memberId);
      if ("error" in withdrawn) {
        const status = withdrawn.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(withdrawn.error, withdrawn.message));
      }
      return reply.status(204).send();
    },
  );

  // POST /workspaces/:workspaceId/members/:memberId/deactivate
  fastify.post<{ Params: { workspaceId: string; memberId: string } }>(
    "/workspaces/:workspaceId/members/:memberId/deactivate",
    { preHandler: [requireCapability("manage_members")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, memberId } = request.params;
      const gate = await requireAdmin(workspaceId, request.user.id, memberId);
      if (!gate.ok) return reply.status(gate.status).send(error(gate.code, gate.message));

      const member = await fastify.prisma.workspaceMember.findFirst({
        where: { id: memberId, workspaceId },
        include: { user: { select: { clerkId: true } } },
      });
      if (!member) return reply.status(404).send(error("NOT_FOUND", "Member not found"));
      if (member.userId === request.user.id) {
        return reply.status(400).send(error("SELF_ACTION", "You can't deactivate yourself"));
      }
      if (member.role === "OWNER") {
        return reply.status(400).send(error("CANNOT_DEACTIVATE_OWNER", "Owners can't be deactivated — transfer ownership first"));
      }
      // An invite nobody has accepted is withdrawn, not deactivated: a
      // deactivated row keeps its token (feature 078, T142).
      if (inviteService.isPendingInvite(member)) {
        return reply
          .status(409)
          .send(error("CONFLICT", "This person has not accepted the invite yet. Withdraw the invite instead."));
      }
      if (!member.isActive) {
        return reply.send(success({ ok: true, alreadyInState: true }));
      }
      // Feature 080 (T103): the member's workflows pause and pass to the workspace owner, in the same transaction.
      const ownerLeft = await workspaceService.deactivateWorkspaceMember(fastify.prisma, {
        workspaceId,
        memberId,
        userId: member.userId,
      });
      await notifyOwnerLeft(fastify.prisma, ownerLeft);
      await workspaceService.syncWorkspaceCompanySeats(fastify.prisma, workspaceId);
      return reply.send(success({ ok: true }));
    },
  );

  // POST /workspaces/:workspaceId/members/:memberId/reactivate
  fastify.post<{ Params: { workspaceId: string; memberId: string } }>(
    "/workspaces/:workspaceId/members/:memberId/reactivate",
    { preHandler: [requireCapability("manage_members")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, memberId } = request.params;
      const gate = await requireAdmin(workspaceId, request.user.id, memberId);
      if (!gate.ok) return reply.status(gate.status).send(error(gate.code, gate.message));

      // T229: reactivating a member adds a billable seat; the caller may
      // confirm the charge with confirmSeatCharge in the (optional) body.
      const data = request.body === undefined ? { confirmSeatCharge: undefined } : validate(ReactivateMemberSchema, request.body);
      const member = await fastify.prisma.workspaceMember.findFirst({
        where: { id: memberId, workspaceId },
      });
      if (!member) return reply.status(404).send(error("NOT_FOUND", "Member not found"));
      const reactivateResult = await workspaceService.reactivateWorkspaceMember(
        fastify.prisma,
        workspaceId,
        memberId,
        request.user.id,
        data.confirmSeatCharge,
      );
      if (isPlanError(reactivateResult)) {
        return sendPlanError(reply, reactivateResult);
      }
      if (isServiceError(reactivateResult)) {
        // SEAT_CHARGE_CONFIRMATION_REQUIRED (T229) carries the cost details
        // the client re-sends the reactivation with.
        const details = "details" in reactivateResult ? reactivateResult.details : undefined;
        const status =
          reactivateResult.error === "CONFLICT" || reactivateResult.error === "LAST_OWNER" || reactivateResult.error === SEAT_CHARGE_CONFIRMATION_REQUIRED
            ? 409
            : reactivateResult.error === "FORBIDDEN"
              ? 403
              : 404;
        return reply.status(status).send(error(reactivateResult.error, reactivateResult.message, details));
      }
      return reply.send(success(reactivateResult.data));
    },
  );

  // DELETE /workspaces/:workspaceId/members/:memberId — hard delete
  fastify.delete<{ Params: { workspaceId: string; memberId: string } }>(
    "/workspaces/:workspaceId/members/:memberId",
    { preHandler: [requireCapability("manage_members")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workspaceId, memberId } = request.params;
      const gate = await requireAdmin(workspaceId, request.user.id, memberId);
      if (!gate.ok) return reply.status(gate.status).send(error(gate.code, gate.message));

      const member = await fastify.prisma.workspaceMember.findFirst({
        where: { id: memberId, workspaceId },
        select: { id: true, userId: true, role: true, inviteTokenHash: true, user: { select: { clerkId: true } } },
      });
      if (!member) return reply.status(404).send(error("NOT_FOUND", "Member not found"));

      // Spec 078 phase 8: removing a still-PENDING member is a withdrawal —
      // the row goes, the token dies with it, an orphaned placeholder user is
      // removed and seats are re-synced.
      if (inviteService.isPendingInvite(member)) {
        const withdrawn = await inviteService.withdrawWorkspaceInvite(fastify.prisma, workspaceId, member.id);
        if ("error" in withdrawn) {
          const status = withdrawn.error === "NOT_FOUND" ? 404 : 400;
          return reply.status(status).send(error(withdrawn.error, withdrawn.message));
        }
        return reply.status(204).send();
      }

      if (member.userId === request.user.id) {
        return reply.status(400).send(error("SELF_ACTION", "You can't remove yourself — leave the workspace instead"));
      }
      if (member.role === "OWNER") {
        // Must not delete the last owner. One who left stays in the list and does not count.
        const otherOwners = await fastify.prisma.workspaceMember.count({
          where: { workspaceId, role: "OWNER", isActive: true, inviteTokenHash: null, id: { not: memberId } },
        });
        if (otherOwners === 0) {
          return reply
            .status(400)
            .send(error("LAST_OWNER", "Can't remove the last owner — transfer ownership first"));
        }
      }
      // Spec 080 (T103): the removed member's workflows pause and pass to the workspace owner, in the same transaction.
      const ownerLeft = await workspaceService.removeWorkspaceMember(fastify.prisma, {
        workspaceId,
        memberId,
        userId: member.userId,
      });
      await notifyOwnerLeft(fastify.prisma, ownerLeft);
      await workspaceService.syncWorkspaceCompanySeats(fastify.prisma, workspaceId);
      return reply.status(204).send();
    },
  );

  // POST /workspaces/:workspaceId/leave — the caller removes themselves.
  // Deliberately requires no capability: leaving is a member's own decision,
  // and gating it behind manage_members would mean only admins could leave.
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/leave",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await workspaceService.leaveWorkspace(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
      );
      if ("error" in result) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
