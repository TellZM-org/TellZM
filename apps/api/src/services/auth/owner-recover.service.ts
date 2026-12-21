import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { normalizeEmail } from "../../lib/normalize-email.js";
import { getPort } from "../../edition/registry.js";
import { makeOwnerAdministrator } from "../installation.service.js";
import { clearAccountAttempts } from "./attempt-limit.service.js";
import { createPasswordResetLink } from "./password-change.service.js";
import { recordSecurityEvent } from "./security-event.service.js";
import { disconnectLocalSessionSockets } from "./session-cutoff.service.js";
import { endAllSessions } from "./session.service.js";
import { disableTwoStep } from "./totp.service.js";

const LINK_VALID_MS = 60 * 60 * 1000;

export type OwnerRecoverError = {
  error: "UNSUPPORTED" | "NOT_FOUND" | "FORBIDDEN" | "AMBIGUOUS";
  message: string;
};

export type OwnerRecoverInput = { email: string; makeOwner: boolean; companySlug?: string };

/**
 * Lets an owner in again from the server, when nobody is left who could do it in the app. Whoever
 * can run this owns the machine, so there is nothing to prove; the security log says it happened.
 *
 * The role is written here and not through company-member.service: that service needs an acting
 * owner, and using the name of one would put a false entry on that person.
 */
export async function ownerRecover(
  db: PrismaClient,
  input: OwnerRecoverInput,
  redis: Redis | null = null,
): Promise<{ resetUrl: string; madeOwnerOf: string | null } | OwnerRecoverError> {
  if (!getPort("auth").localAccounts) {
    return { error: "UNSUPPORTED", message: "This command works only with the built-in sign-in." };
  }

  const user = await db.user.findFirst({
    where: { email: normalizeEmail(input.email), deletedAt: null },
    select: { id: true },
  });
  if (!user) return { error: "NOT_FOUND", message: `No account uses the address ${input.email.trim()}.` };

  const memberships = await db.companyMember.findMany({
    where: {
      userId: user.id,
      isActive: true,
      company: { deletedAt: null, ...(input.companySlug ? { slug: input.companySlug } : {}) },
    },
    select: { companyId: true, role: true, company: { select: { name: true } } },
  });
  const [membership, second] = memberships;
  if (!membership) {
    return { error: "NOT_FOUND", message: "This person is not an active member of the company." };
  }

  let promote: { companyId: string; name: string } | null = null;
  if (input.makeOwner) {
    if (second) {
      return {
        error: "AMBIGUOUS",
        message: "This person belongs to more than one company. Say which one with --company <slug>.",
      };
    }
    if (membership.role !== "OWNER") promote = { companyId: membership.companyId, name: membership.company.name };
  } else if (!memberships.some((m) => m.role === "OWNER")) {
    return {
      error: "FORBIDDEN",
      message: "This person is not an owner. If the owner has left, add --make-owner to make this person one.",
    };
  }

  const email = normalizeEmail(input.email);
  let endedSessions: string[] = [];
  const resetUrl = await db.$transaction(async (tx) => {
    if (promote) {
      await tx.companyMember.update({
        where: { companyId_userId: { companyId: promote.companyId, userId: user.id } },
        data: { role: "OWNER" },
      });
    }
    await makeOwnerAdministrator(tx, user.id);
    // A person restored from another installation has no credential yet; the link makes one.
    if ((await tx.localCredential.count({ where: { userId: user.id } })) > 0) await disableTwoStep(tx, user.id);
    endedSessions = await endAllSessions(tx, user.id, "two_step_reset");
    await recordSecurityEvent(tx, {
      type: "owner_restored_from_server",
      actorId: null,
      subjectUserId: user.id,
      ipAddress: null,
    });
    return createPasswordResetLink(tx, { userId: user.id, createdById: null, validForMs: LINK_VALID_MS });
  });
  void disconnectLocalSessionSockets(endedSessions);
  await clearAccountAttempts(redis, email);
  return { resetUrl, madeOwnerOf: promote?.name ?? null };
}
