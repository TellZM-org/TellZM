import type { PrismaClient } from "@prisma/client";
import { recordBillingAudit } from "../edition/entitlements.js";
import { appUrl } from "../lib/public-urls.js";
import { dispatchNotification } from "./notification-dispatcher.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** BillingAuditLog action recording that a limit notice was sent (reason = automationId). */
const LIMIT_NOTICE_AUDIT_ACTION = "billing.automation_limit_refused";

function absoluteAppUrl(path: string): string {
  const base = appUrl();
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

// One process must not send twice while the first notice is still being written.
const limitNoticeInFlight = new Set<string>();

/** Clears the in-flight limit-notice guard (tests only). */
export function resetLimitNoticeDedupForTests(): void {
  limitNoticeInFlight.clear();
}

export type AutomationLimitRefusal = {
  /** The company the automation belongs to (the dedup row is company-scoped). */
  companyId: string;
  /**
   * Who to notify. The automation's creator while they remain an active,
   * non-deleted member of the company; otherwise the company's active
   * owners (resolveRefusalRecipients).
   */
  ownerUserIds: string[];
  /** Short machine kind, e.g. "workflow" / "page_schedule" / "app_wire". */
  automationKind: string;
  /** The automation's id — the once-a-day dedup key. */
  automationId: string;
  automationName: string;
  /** Human reason, e.g. the refusal message. */
  reason: string;
  /** The billing/upgrade link carried by the refusal (details.upgradeUrl). */
  upgradeUrl: string;
};

/**
 * The once-a-day notice for a run refused by a NUMERIC plan limit
 * (FR-037): the automation's owner is told the reason and gets the billing
 * link. "Once a day" is stored as data in BillingAuditLog (indexed
 * companyId + createdAt; `reason` carries the automation id — no JSON-path
 * query, and independent of the in_app channel). Never throws.
 */
export async function notifyAutomationLimitRefusedDaily(
  prisma: PrismaClient,
  refusal: AutomationLimitRefusal,
): Promise<void> {
  const dedupKey = `${refusal.companyId}:${refusal.automationId}`;
  if (limitNoticeInFlight.has(dedupKey)) return;
  limitNoticeInFlight.add(dedupKey);
  try {
    const recent = await prisma.billingAuditLog.findFirst({
      where: {
        companyId: refusal.companyId,
        action: LIMIT_NOTICE_AUDIT_ACTION,
        reason: refusal.automationId,
        createdAt: { gte: new Date(Date.now() - DAY_MS) },
      },
      select: { id: true },
    });
    if (recent) return;

    for (const userId of refusal.ownerUserIds) {
      try {
        await dispatchNotification(prisma, {
          typeKey: "billing.automation_limit_refused",
          userId,
          workspaceId: null,
          about: null,
          title: `A ${refusal.automationKind} run hit its plan limit`,
          body: `"${refusal.automationName}" was refused: ${refusal.reason} Manage the plan from the billing page.`,
          data: {
            automationId: refusal.automationId,
            automationKind: refusal.automationKind,
            automationName: refusal.automationName,
            reason: refusal.reason,
            url: refusal.upgradeUrl,
          },
        });
      } catch (err) {
        console.error(
          `[automation-limit-notice] billing.automation_limit_refused not delivered to user ${userId}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    await recordBillingAudit(prisma, {
      companyId: refusal.companyId,
      actorType: "SYSTEM",
      action: LIMIT_NOTICE_AUDIT_ACTION,
      reason: refusal.automationId,
      after: {
        automationId: refusal.automationId,
        automationKind: refusal.automationKind,
        notifiedUserIds: refusal.ownerUserIds,
      },
    });
  } catch (err) {
    console.error(
      `[automation-limit-notice] billing.automation_limit_refused not recorded for ${refusal.automationId}:`,
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    limitNoticeInFlight.delete(dedupKey);
  }
}

/**
 * Convenience for callers that already hold a PLAN_LIMIT_EXCEEDED refusal:
 * turns the DetailedError into the daily owner notice.
 */
export async function notifyLimitRefusalFromError(
  prisma: PrismaClient,
  args: {
    ownerUserIds: string[];
    companyId: string;
    automationKind: string;
    automationId: string;
    automationName: string;
    error: { message: string; details?: unknown };
  },
): Promise<void> {
  const details = args.error.details as { upgradeUrl?: string } | undefined;
  const upgradeUrl = absoluteAppUrl(
    typeof details?.upgradeUrl === "string" ? details.upgradeUrl : "/settings/billing",
  );
  await notifyAutomationLimitRefusedDaily(prisma, {
    companyId: args.companyId,
    ownerUserIds: args.ownerUserIds,
    automationKind: args.automationKind,
    automationId: args.automationId,
    automationName: args.automationName,
    reason: args.error.message,
    upgradeUrl,
  });
}
