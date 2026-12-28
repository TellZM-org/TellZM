/**
 * Workspace-admin-driven user profile updates.
 *
 * Identity (email, phone, password) lives in Clerk and belongs to the member:
 * since hotfix 078 the service refuses identity fields for a non-placeholder
 * target with IDENTITY_NOT_EDITABLE — a workspace admin may edit the display
 * name only (via Clerk, then mirrored to the local DB). A pending invitee
 * (placeholder) has no Clerk identity yet, so their name, email and phone are
 * edited locally — but their email is editable only while that User row has
 * no membership anywhere else (no other workspace, no CompanyMember row at
 * all, and the user is not a system admin), because a second invite of the
 * same address reuses the row and sign-in linking inherits its memberships
 * (refused with IDENTITY_NOT_EDITABLE otherwise).
 * Failures from Clerk surface to the caller.
 */
import type { PrismaClient } from "@prisma/client";
import { IDENTITY_NOT_EDITABLE } from "@axon/shared-types";
import { renameIdentity } from "../edition/auth.js";
import type { ServiceResult } from "../lib/service-result.js";
import { queueEmailJob } from "./mail/queue.js";
import { syncWorkspaceCompanySeats } from "./workspace.service.js";
import { isDemoUser, isDemoWorkspace } from "../edition/demo.js";
import { appUrl } from "../lib/public-urls.js";
import { getPort } from "../edition/registry.js";
import { buildInvitePageUrl } from "../lib/invite-public-url.js";
import { resolveWorkspaceInviteUrlForResponse } from "./workspace-invite-delivery.service.js";
import { recordInvitationLinkCreated } from "../lib/invitation-link-audit.js";
import { issueInviteToken } from "./invite.service.js";
import { refuseStrongerPerson } from "./role-limits.js";

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type MemberProfilePatch = {
  name?: string;
  email?: string;
  phone?: string | null;
  password?: string;
};

export async function updateMemberProfile(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    targetUserId: string;
    actorUserId: string;
    patch: MemberProfilePatch;
    /**
     * Spec 078 T205 — the auth plugin's user cache (`user:<clerkId>`, a few
     * minutes TTL). The route passes fastify.redis so an admin rename takes
     * effect immediately, the way PATCH /users/me invalidates its own write.
     * Omitting it keeps the old stale-cache behaviour (callers without Redis).
     */
    redis?: { del(key: string): Promise<unknown> };
  },
): Promise<ServiceResult<{
  userId: string;
  name: string | null;
  email: string;
  phone: string | null;
  passwordChanged: boolean;
  /** Community edition only: a fresh invite link after the invite email changed. */
  inviteUrl?: string;
}>> {
  const { workspaceId, targetUserId, actorUserId, patch } = args;

  // 1. Authorize: actor must be an ACTIVE OWNER or ADMIN of a workspace that
  // is not soft-deleted — a deactivated admin (row kept, isActive false) or a
  // member of a deleted workspace counts exactly as "not a member".
  const actor = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: actorUserId } },
    include: { workspace: { select: { deletedAt: true } } },
  });
  if (!actor || !actor.isActive || actor.workspace.deletedAt) {
    return { error: "FORBIDDEN", message: "Not a workspace member" };
  }
  if (actor.role !== "OWNER" && actor.role !== "ADMIN") {
    return { error: "FORBIDDEN", message: "Only workspace owners and admins can edit member profiles" };
  }

  // 2. Target must be a member of this workspace too.
  const target = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
    include: { user: true },
  });
  if (!target) return { error: "NOT_FOUND", message: "Target user is not a member of this workspace" };

  const user = target.user;
  if (user.deletedAt) {
    return { error: "NOT_FOUND", message: "Target user is not a member of this workspace" };
  }
  const isPlaceholder = user.clerkId.startsWith("placeholder_");

  // Pending invitee — no Clerk identity yet. Update local DB only and, when
  // the invite email changes, re-queue the invite email so it lands in the
  // new inbox.
  if (isPlaceholder) {
    if (patch.password !== undefined) {
      return {
        error: "BAD_REQUEST",
        message: "Cannot set password for an invited user — they choose one when they accept the invite",
      };
    }
    // A pending invitee is ONE global User row found by email: a second invite
    // of the same address adds that row to another workspace, and sign-in
    // linking inherits every membership on it — so an email change here
    // rewrites the identity another workspace invited. The email may change
    // only while the row has no membership anywhere else (no other workspace,
    // no CompanyMember row at all — a workspace admin is not a company admin)
    // and the user is not a system admin. Name and phone are never affected.
    if (patch.email !== undefined) {
      const [otherWorkspaces, anyCompanyMemberships] = await Promise.all([
        prisma.workspaceMember.count({
          where: { userId: targetUserId, workspaceId: { not: workspaceId } },
        }),
        prisma.companyMember.count({
          where: { userId: targetUserId },
        }),
      ]);
      if (otherWorkspaces > 0 || anyCompanyMemberships > 0 || user.isSystemAdmin) {
        return {
          error: IDENTITY_NOT_EDITABLE,
          message:
            "This person also has a pending invitation somewhere else, so their email cannot be changed here. Remove them from this workspace and invite the correct address instead.",
        };
      }
      // Whoever gets the invitation gets its role: with another address it could be the acting person themselves.
      const tooWide = await refuseStrongerPerson(prisma, { workspaceId, actorId: actorUserId }, target);
      if (tooWide) return tooWide;
    }
    const dbUpdate: Record<string, unknown> = {};
    if (patch.name !== undefined) dbUpdate["name"] = patch.name.trim();
    if (patch.email !== undefined) {
      // Sign-in matches the stored email case-sensitively and the identity
      // provider lower-cases, so normalise before comparing and storing.
      const trimmedEmail = patch.email.trim();
      if (trimmedEmail !== "" && !EMAIL_SHAPE.test(trimmedEmail)) {
        return { error: "VALIDATION", message: "Enter a valid email address" };
      }
      const normalisedEmail = trimmedEmail.toLowerCase();
      if (normalisedEmail !== "" && normalisedEmail !== user.email) {
        dbUpdate["email"] = normalisedEmail;
      }
    }
    if (patch.phone !== undefined) {
      dbUpdate["phone"] = patch.phone === null || patch.phone.trim() === "" ? null : patch.phone.trim();
    }
    if (Object.keys(dbUpdate).length === 0) {
      return {
        data: {
          userId: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone ?? null,
          passwordChanged: false,
        },
      };
    }

    let updated = user;
    try {
      updated = await prisma.user.update({
        where: { id: user.id },
        data: dbUpdate as Parameters<typeof prisma.user.update>[0]["data"],
      });
    } catch (err) {
      // Most likely a unique-email collision (someone else already uses this address).
      const msg = err instanceof Error ? err.message : "Database update failed";
      return { error: "VALIDATION", message: `Could not update invited user: ${msg}` };
    }

    let inviteUrl: string | undefined;

    // Email changed — refresh invite stamp + re-send the invite to the new inbox.
    // Spec 078 T067 — NOT in a demo sandbox: the acting demo owner could PATCH
    // their own member email to any address and this path would email it, an
    // arbitrary-recipient email from the platform. Skipped entirely (stamp +
    // email) with one info line.
    if (dbUpdate["email"]) {
      if (await isDemoWorkspace(prisma, workspaceId)) {
        // eslint-disable-next-line no-console
        console.info(
          `[member-profile] invite resend skipped: demo sandbox workspace=${workspaceId} target=${targetUserId}`,
        );
      } else if (await isDemoUser(prisma, actorUserId)) {
        // eslint-disable-next-line no-console
        console.info(
          `[member-profile] invite resend skipped: actor is a demo user actor=${actorUserId} target=${targetUserId}`,
        );
      } else {
      const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { name: true, slug: true },
      });
      const actorUser = await prisma.user.findUnique({
        where: { id: actorUserId },
        select: { name: true, email: true },
      });
      // Without a sign-up page, the workspace address opens nothing for a person who has no account yet.
      const issued = getPort("auth").localAccounts ? issueInviteToken() : null;
      try {
        await prisma.workspaceMember.update({
          where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
          data: {
            invitedAt: new Date(),
            ...(issued ? { inviteTokenHash: issued.tokenHash, inviteExpiresAt: issued.expiresAt } : {}),
          },
        });
        if (issued) {
          inviteUrl = await resolveWorkspaceInviteUrlForResponse(prisma, {
            workspaceId,
            inviterUserId: actorUserId,
            inviteeUserId: targetUserId,
            token: issued.token,
          });
          if (inviteUrl) {
            await recordInvitationLinkCreated(prisma, {
              actorId: actorUserId,
              subjectUserId: targetUserId,
              ipAddress: null,
            });
          }
        }
        await syncWorkspaceCompanySeats(prisma, workspaceId);
        if (workspace) {
          await queueEmailJob(
            "send-email",
            {
              type: "workspace_invite",
              to: updated.email,
              inviterName: actorUser?.name ?? actorUser?.email ?? "A teammate",
              workspaceName: workspace.name,
              // The mail goes to the invited person: always their link, also when the answer may not show it.
              joinUrl: `${appUrl()}/${issued ? `invite/${issued.token}` : workspace.slug}`,
            },
            {
              removeOnComplete: 100,
              removeOnFail: 100,
              attempts: 3,
              backoff: { type: "exponential", delay: 5_000 },
            },
          );
        }
      } catch (err) {
        // Don't roll back the profile change if the email queue fails — the admin
        // can hit "Resend invite" from the menu as a manual recovery.
        console.error("[member-profile] resend-on-email-change failed:", err);
      }
      }
    }

    console.log(
      `[member-profile] actor=${actorUserId} ws=${workspaceId} target=${targetUserId} (placeholder)`,
      `changes={ ${Object.keys(dbUpdate).join(",")} }${dbUpdate["email"] ? " + invite resent" : ""}`,
    );
    return {
      data: {
        userId: updated.id,
        name: updated.name ?? null,
        email: updated.email,
        phone: updated.phone ?? null,
        passwordChanged: false,
        ...(inviteUrl ? { inviteUrl } : {}),
      },
    };
  }

  // H1 (hotfix 078): a member's identity fields (password, email, phone) can
  // be changed only by that member. A workspace admin may edit the display
  // name only. Refused wholesale — no partial application, before any
  // identity-provider call or database write.
  if (patch.password !== undefined || patch.email !== undefined || patch.phone !== undefined) {
    return {
      error: IDENTITY_NOT_EDITABLE,
      message:
        "A member's email, phone and password can be changed only by that member. Ask them to use the reset link on the sign-in page.",
    };
  }

  // 3. Name — the edition auth port updates the external identity when one exists.
  if (patch.name !== undefined) {
    try {
      await renameIdentity(user, patch.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Clerk update failed";
      return { error: "CLERK_ERROR", message: msg };
    }
  }

  // 4. Mirror the name to the local DB (best effort — Clerk webhooks will reconcile).
  let updated = user;
  if (patch.name !== undefined) {
    updated = await prisma.user.update({
      where: { id: user.id },
      data: { name: patch.name.trim() },
    });
    // Spec 078 T205 — drop the cached user row so the new name is served on
    // the member's very next request, like PATCH /users/me does.
    try {
      await args.redis?.del(`user:${user.clerkId}`);
    } catch (err) {
      // A cache failure must not fail the rename; the TTL bounds the staleness.
      console.error("[member-profile] user cache invalidation failed:", err);
    }
  }

  // Audit — minimal console log (no dedicated audit table for user-profile edits yet).
  console.log(
    `[member-profile] actor=${actorUserId} ws=${workspaceId} target=${targetUserId}`,
    `changes={ ${patch.name !== undefined ? "name" : ""} }`,
  );

  return {
    data: {
      userId: updated.id,
      name: updated.name ?? null,
      email: updated.email,
      phone: updated.phone ?? null,
      passwordChanged: false,
    },
  };
}
