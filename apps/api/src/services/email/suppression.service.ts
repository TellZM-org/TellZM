/**
 * Email opt-out and suppression (spec 078 phase 9, T152/T154, research R39).
 *
 * ONE decision point for every outbound email, used by BOTH the notification
 * dispatcher (queue time) and the email worker (send time — a job queued
 * before an opt-out is still stopped at send time).
 *
 * Rules:
 *   - Per-user opt-out by category lives in the `email.optOut` preference
 *     (data-model.md). Essential categories — billing and security, plus the
 *     transactional invite emails — ignore opt-out, and the reading side
 *     filters them out of any stored list (defence in depth against a
 *     corrupt or legacy row).
 *   - The EmailSuppression table holds addresses the provider has told us
 *     about. A hard BOUNCE blocks every send (the mail cannot arrive); a
 *     COMPLAINT or MANUAL row blocks only non-essential mail — the
 *     suppression table is "checked by the email worker for every
 *     non-essential send" (data-model.md), and billing/security ignore
 *     opt-out by the same research decision.
 *   - A demo user never causes an email.
 *
 * Also home of the signed one-click unsubscribe token: HMAC-SHA256 over
 * `{ userId, category }` with a key DERIVED from the existing ENCRYPTION_KEY
 * (label `unsubscribe-token-v1`) — the same derivation pattern as
 * diagram/thumbnail-url.service.ts, so no new environment variable. No
 * expiry: an unsubscribe link in an old email must keep working. Comparison
 * is constant-time.
 *
 * Never log an email address or a token from this module.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  EMAIL_CATEGORIES,
  EMAIL_OPT_OUT_PREFERENCE_KEY,
  EmailOptOutPreferenceSchema,
  isEssentialEmail,
  isEssentialEmailCategory,
  type EmailCategory,
} from "@axon/shared-types";
import { normalizeEmail } from "../../lib/normalize-email.js";
import { appUrl } from "../../lib/public-urls.js";

// ─── The decision ────────────────────────────────────────────

export type EmailSendDecision =
  | { send: true }
  | {
      send: false;
      reason:
        | "no_recipient"
        | "demo_user"
        | "opted_out"
        | "suppressed_bounce"
        | "suppressed";
    };

export type ShouldSendEmailArgs = {
  /** Recipient user id, when known (demo + opt-out checks need it). */
  userId?: string | null;
  /** Recipient address (a single address; callers loop for fan-outs). */
  email: string | null | undefined;
  /** The email's category. */
  category: EmailCategory;
  /** The notification/email-job type, when known — invites are essential
   *  beyond their category. */
  type?: string | null;
};

/** The opted-out categories of a user, essential entries filtered out. */
export async function readOptOutCategories(
  prisma: PrismaClient,
  userId: string,
): Promise<EmailCategory[]> {
  const row = await prisma.userPreference.findUnique({
    where: { userId_key: { userId, key: EMAIL_OPT_OUT_PREFERENCE_KEY } },
    select: { value: true },
  });
  if (!row || !Array.isArray(row.value)) return [];
  const parsed = EmailOptOutPreferenceSchema.safeParse(row.value);
  return parsed.success ? parsed.data : [];
}

async function isSuppressed(
  prisma: PrismaClient,
  email: string,
): Promise<"BOUNCE" | "COMPLAINT" | "MANUAL" | null> {
  const row = await prisma.emailSuppression.findUnique({
    where: { email: email.toLowerCase() },
    select: { reason: true },
  });
  return row?.reason ?? null;
}

/**
 * The single send/don't-send decision. Never throws for an unconfigured
 * preference or a missing suppression table row — absence means allow.
 */
export async function shouldSendEmail(
  prisma: PrismaClient,
  args: ShouldSendEmailArgs,
): Promise<EmailSendDecision> {
  if (!args.email || args.email.trim() === "") return { send: false, reason: "no_recipient" };
  const email = normalizeEmail(args.email);
  if (email === "") return { send: false, reason: "no_recipient" };

  const essential = isEssentialEmail({ category: args.category, type: args.type });

  if (args.userId) {
    const user = await prisma.user.findUnique({
      where: { id: args.userId },
      select: { isDemoUser: true },
    });
    if (user?.isDemoUser === true) return { send: false, reason: "demo_user" };
    if (!essential) {
      const optOut = await readOptOutCategories(prisma, args.userId);
      if (optOut.includes(args.category)) return { send: false, reason: "opted_out" };
    }
  }

  const reason = await isSuppressed(prisma, email);
  if (reason === "BOUNCE") return { send: false, reason: "suppressed_bounce" };
  // A complaint or a manual entry stops everything except billing and
  // security mail. That includes invites: an invite ignores a person's own
  // category opt-out (someone asked for them to join), but an address that
  // reported our mail as unwanted gets no further invitations.
  if (reason !== null && !isEssentialEmailCategory(args.category)) {
    return { send: false, reason: "suppressed" };
  }

  return { send: true };
}

// ─── Preference writes ───────────────────────────────────────

/** Merge `category` into the user's opt-out. Essential categories are
 *  ignored (the answer stays 200 — see POST /email/unsubscribe). Idempotent. */
export async function optOutCategory(
  prisma: PrismaClient,
  userId: string,
  category: EmailCategory,
): Promise<void> {
  if (isEssentialEmailCategory(category)) return;
  const current = await readOptOutCategories(prisma, userId);
  if (current.includes(category)) return;
  const next = [...current, category];
  await prisma.userPreference.upsert({
    where: { userId_key: { userId, key: EMAIL_OPT_OUT_PREFERENCE_KEY } },
    create: { userId, key: EMAIL_OPT_OUT_PREFERENCE_KEY, value: next },
    update: { value: next },
  });
}

/** Replace the user's opt-out list (PUT /users/me/email-preferences). The
 *  caller validates; essential categories are dropped defensively. */
export async function setOptOutCategories(
  prisma: PrismaClient,
  userId: string,
  categories: EmailCategory[],
): Promise<EmailCategory[]> {
  const next = EmailOptOutPreferenceSchema.parse(categories);
  const row = await prisma.userPreference.upsert({
    where: { userId_key: { userId, key: EMAIL_OPT_OUT_PREFERENCE_KEY } },
    create: { userId, key: EMAIL_OPT_OUT_PREFERENCE_KEY, value: next },
    update: { value: next },
    select: { value: true },
  });
  return Array.isArray(row.value) ? (row.value as EmailCategory[]) : [];
}

/**
 * One-click unsubscribe: verify the token, add the category. A valid token
 * for a user that no longer exists answers ok (nothing to unsubscribe, and
 * the route must never distinguish). Invalid token → not ok.
 */
export async function unsubscribeByToken(
  prisma: PrismaClient,
  token: string,
): Promise<{ ok: boolean }> {
  const parsed = verifyUnsubscribeToken(token);
  if (!parsed) return { ok: false };
  const user = await prisma.user.findUnique({ where: { id: parsed.userId }, select: { id: true } });
  if (!user) return { ok: true };
  await optOutCategory(prisma, parsed.userId, parsed.category);
  return { ok: true };
}

// ─── Provider suppression writes (POST /webhooks/email) ──────

export type ProviderSuppressionReason = "BOUNCE" | "COMPLAINT";

export async function recordProviderSuppression(
  prisma: PrismaClient,
  args: { email: string; reason: ProviderSuppressionReason; detail?: Prisma.InputJsonValue },
): Promise<void> {
  const email = normalizeEmail(args.email);
  if (email === "") return;
  await prisma.emailSuppression.upsert({
    where: { email },
    create: { email, reason: args.reason, ...(args.detail !== undefined ? { detail: args.detail } : {}) },
    update: { reason: args.reason, ...(args.detail !== undefined ? { detail: args.detail } : {}) },
  });
}

// ─── The signed unsubscribe token ────────────────────────────

const KEY_DERIVATION_LABEL = "unsubscribe-token-v1";

/**
 * Key DERIVED from the existing ENCRYPTION_KEY (HMAC-SHA256 over the label)
 * — the raw key is never used directly and no new env var is introduced.
 * Null when ENCRYPTION_KEY is absent or not usable hex: minting then yields
 * no token (no unsubscribe link on the mail) and no token verifies.
 */
function signingKey(): Buffer | null {
  const raw = process.env["ENCRYPTION_KEY"];
  if (!raw) return null;
  const key = Buffer.from(raw, "hex");
  if (key.length < 16) return null;
  return createHmac("sha256", key).update(KEY_DERIVATION_LABEL).digest();
}

/** Null only when no signing key is configured. */
export function unsubscribeTokenFor(userId: string, category: EmailCategory): string | null {
  const key = signingKey();
  if (!key) return null;
  const payload = Buffer.from(JSON.stringify({ userId, category }), "utf8").toString("base64url");
  const sig = createHmac("sha256", key).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

/** Null for a missing, malformed, truncated, tampered or cross-domain token. */
export function verifyUnsubscribeToken(token: string): { userId: string; category: EmailCategory } | null {
  if (typeof token !== "string" || token === "") return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  if (!/^[0-9a-f]{64}$/.test(sigHex)) return null;

  const key = signingKey();
  if (!key) return null;
  const expected = Buffer.from(createHmac("sha256", key).update(payloadB64).digest("hex"), "hex");
  const presented = Buffer.from(sigHex, "hex");
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) return null;

  let payload: { userId?: unknown; category?: unknown };
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as typeof payload;
  } catch {
    return null;
  }
  if (typeof payload.userId !== "string" || payload.userId === "") return null;
  if (typeof payload.category !== "string" || !(EMAIL_CATEGORIES as readonly string[]).includes(payload.category)) {
    return null;
  }
  // The include-check above validated the category against the union.
  return { userId: payload.userId, category: payload.category as EmailCategory };
}

// ─── The unsubscribe link for outbound mail ──────────────────

/**
 * The API-public unsubscribe URL carried in List-Unsubscribe headers and
 * non-essential email bodies. Base is FILE_PUBLIC_BASE_URL — documented as
 * THE API public origin (prod api.tellzm.com) — with APP_URL as fallback;
 * null when neither is configured (the link and headers are then omitted
 * rather than emitted broken). No new environment variable.
 */
export function unsubscribeUrlFor(token: string): string | null {
  // The API origin only. APP_URL is the WEB origin, which has no
  // /email/unsubscribe path: falling back to it produced a dead link wherever
  // FILE_PUBLIC_BASE_URL is unset (UAT, 2026-12-12).
  const base = (process.env["FILE_PUBLIC_BASE_URL"] ?? "").replace(/\/+$/, "");
  if (!base) return null;
  return `${base}/email/unsubscribe?token=${encodeURIComponent(token)}`;
}

/** The web confirmation page a GET lands on (route side). */
export function unsubscribedPageUrlFor(token: string): string {
  return `${appUrl()}/email/unsubscribed?token=${encodeURIComponent(token)}`;
}
