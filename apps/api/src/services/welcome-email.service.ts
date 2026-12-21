/**
 * Welcome email (spec 078 T149, research R37).
 *
 * Sent ONCE per account, from the two places an account row comes into being:
 * auth.plugin.ts's first-sign-in path (a brand-new row — and, for rows that
 * pre-existed the sign-in, right after the link transaction commits) and the
 * identity provider's `user.created` webhook, which creates the row first
 * wherever it is configured. The `welcome.sentAt` user
 * preference is the once-guard, written BEFORE the send is queued: the
 * (userId, key) unique constraint means only the request whose create wins
 * sends — two concurrent first requests cannot produce two emails.
 *
 * The email goes through the emails queue (BullMQ → email.worker.ts), the
 * same surface the workspace invite uses — never a direct provider call.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { queueEmailJob } from "./mail/queue.js";
import { isMailAvailable } from "./mail/transport.js";
import { isDemoUser } from "../edition/demo.js";
import { appUrl, supportEmail } from "../lib/public-urls.js";

export const WELCOME_PREFERENCE_KEY = "welcome.sentAt";

function isPlaceholderEmail(email: string): boolean {
  return email.toLowerCase().endsWith("@placeholder.local");
}

function isPlaceholderClerkId(clerkId: string | null): boolean {
  // A placeholder row (clerkId starting `placeholder_`) was created by an
  // invite and has never been signed in to — it is not an account yet.
  return typeof clerkId === "string" && clerkId.startsWith("placeholder_");
}

export type WelcomeEligibility =
  | { eligible: true }
  | { eligible: false; reason: "demo_user" | "placeholder_row" | "placeholder_email" };

export type WelcomeSkipReason = "demo_user" | "placeholder_row" | "placeholder_email" | "already_sent" | "no_mail";

/** The pre-flight checks, split out so tests (and the caller) can read them. */
export async function welcomeEligibility(
  prisma: PrismaClient,
  user: { id: string; email: string; clerkId: string | null },
): Promise<WelcomeEligibility> {
  if (isPlaceholderClerkId(user.clerkId)) return { eligible: false, reason: "placeholder_row" };
  if (isPlaceholderEmail(user.email)) return { eligible: false, reason: "placeholder_email" };
  if (await isDemoUser(prisma, user.id)) return { eligible: false, reason: "demo_user" };
  return { eligible: true };
}

/**
 * Claim the once-guard, then queue the email. Returns whether a send was
 * queued. Never throws for an already-claimed guard — a unique-violation
 * loser just skips (that is the concurrency contract, not an error).
 */
export async function sendWelcomeEmailOnce(
  prisma: PrismaClient,
  user: { id: string; email: string; clerkId: string | null; name?: string | null },
): Promise<{ queued: boolean; skipReason?: WelcomeSkipReason }> {
  const eligibility = await welcomeEligibility(prisma, user);
  if (!eligibility.eligible) {
    // eslint-disable-next-line no-console
    console.info(
      `[welcome] email skipped (${eligibility.reason}): user=${user.id}`,
    );
    return { queued: false, skipReason: eligibility.reason };
  }

  // Before the guard, so that nobody is marked as greeted who was not.
  if (!isMailAvailable()) return { queued: false, skipReason: "no_mail" };

  // Guard BEFORE the enqueue. A concurrent first request that loses this
  // create (P2002 on @@unique([userId, key])) must not send either — the
  // winner is the only sender.
  try {
    await prisma.userPreference.create({
      data: {
        userId: user.id,
        key: WELCOME_PREFERENCE_KEY,
        value: new Date().toISOString(),
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { queued: false, skipReason: "already_sent" };
    }
    throw err;
  }

  const firstName = user.name ? user.name.split(" ")[0] ?? null : null;
  await queueEmailJob(
    "send-email",
    {
      type: "account.welcome",
      to: user.email,
      // Rides along for the email worker's send-time suppression gate
      // (spec 078 phase 9): an opt-out recorded after the queueing still
      // stops the welcome email, and a suppressed address gets none.
      userId: user.id,
      firstName,
      appUrl: appUrl(),
      supportEmail: supportEmail() ?? null,
    },
    {
      removeOnComplete: 100,
      removeOnFail: 100,
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
    },
  );
  return { queued: true };
}
