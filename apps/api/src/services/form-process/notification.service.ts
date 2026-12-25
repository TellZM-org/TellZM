/**
 * Form-process notification service.
 *
 * Routes notifications through user preferences:
 *   - in_app_only: Notification model only
 *   - email_only:  Email queue only
 *   - both:        Both (default)
 *   - digest:      In-app immediately + batched email every 4h
 *
 * All 5 triggers:
 *   1. node_active     — owner of newly activated node
 *   2. node_stale      — original submitter of invalidated node
 *   3. sla_milestone   — template responsible user at 50/75/100%
 *   4. instance_complete — triggering user
 *   5. instance_blocked — template responsible user
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { queueEmailJob } from "../mail/queue.js";
import { createNotification } from "../notification.service.js";
import { isDemoUser } from "../../edition/demo.js";
import { appUrl } from "../../lib/public-urls.js";

type NotificationChannel = "in_app_only" | "email_only" | "both" | "digest";

type ProcessNotifyPayload = {
  userId: string;
  type: string;
  title: string;
  titleAr?: string;
  body: string;
  bodyAr?: string;
  instanceId: string;
  instanceName: string;
  currentStage?: string;
  statusPageUrl: string;
  data?: Prisma.InputJsonObject;
};

export function buildStatusPageUrl(workspaceSlug: string, instanceId: string): string {
  return `${appUrl()}/${workspaceSlug}/processes/instances/${instanceId}`;
}

/**
 * Get user's notification preference for form-process events.
 */
async function getUserChannel(prisma: PrismaClient, userId: string): Promise<NotificationChannel> {
  const pref = await prisma.userPreference.findUnique({
    where: { userId_key: { userId, key: "form_process_notifications" } },
  });
  if (pref?.value && typeof pref.value === "object" && "channel" in (pref.value as any)) {
    return (pref.value as any).channel as NotificationChannel;
  }
  return "both"; // default
}

/**
 * Get user's preferred language.
 */
async function getUserLanguage(prisma: PrismaClient, userId: string): Promise<"en" | "ar"> {
  const pref = await prisma.userPreference.findUnique({
    where: { userId_key: { userId, key: "language" } },
  });
  if (pref?.value === "ar") return "ar";
  return "en";
}

/**
 * Get user's email address.
 */
async function getUserEmail(prisma: PrismaClient, userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return user?.email ?? null;
}

/**
 * Send a process notification through the user's preferred channel.
 */
export async function sendProcessNotification(
  prisma: PrismaClient,
  payload: ProcessNotifyPayload,
): Promise<void> {
  const channel = await getUserChannel(prisma, payload.userId);
  const language = await getUserLanguage(prisma, payload.userId);

  // In-app notification
  if (channel !== "email_only") {
    await createNotification(prisma, {
      userIds: [payload.userId],
      type: payload.type,
      title: language === "ar" && payload.titleAr ? payload.titleAr : payload.title,
      body: language === "ar" && payload.bodyAr ? payload.bodyAr : payload.body,
      data: { instanceId: payload.instanceId, ...payload.data },
      // The messages name the process, never the run: a run's name can contain a project's.
      about: null,
    }).catch(() => {});
  }

  // Spec 078 T067 — a demo user cannot cause an email to be sent to anyone.
  // The recipient here is a process participant; when that participant is a
  // demo user (in a sandbox, the only participants are demo users), the
  // email/digest legs are dropped and the in-app row still lands.
  const recipientIsDemo = await isDemoUser(prisma, payload.userId);

  // Email notification
  if ((channel === "email_only" || channel === "both") && !recipientIsDemo) {
    const email = await getUserEmail(prisma, payload.userId);
    if (email) {
      await queueEmailJob("send-email", {
        type: "process_notification",
        to: email,
        // Rides along for the email worker's send-time suppression gate
        // (spec 078 phase 9): an opt-out recorded after queueing still
        // stops the send.
        userId: payload.userId,
        heading: payload.title,
        headingAr: payload.titleAr,
        reason: payload.body,
        reasonAr: payload.bodyAr,
        instanceName: payload.instanceName,
        currentStage: payload.currentStage,
        statusPageUrl: payload.statusPageUrl,
        language,
      }, {
        attempts: 3,
        backoff: { type: "exponential", delay: 5000 },
      }).catch(() => {});
    }
  } else if ((channel === "email_only" || channel === "both") && recipientIsDemo) {
    // eslint-disable-next-line no-console
    console.info(
      `[process-notification] email skipped: recipient is a demo user user=${payload.userId} instance=${payload.instanceId}`,
    );
  }

  // Digest: in-app immediately, email batched (handled by digest worker if exists)
  if (channel === "digest" && !recipientIsDemo) {
    const email = await getUserEmail(prisma, payload.userId);
    if (email) {
      await queueEmailJob("digest-item", {
        type: "process_notification",
        userId: payload.userId,
        email,
        // T112: the emails worker (email.worker.ts) addresses the send from
        // `data.to` — the digest job must carry the recipient like every
        // other job on this queue, or it fails with an undefined recipient.
        to: email,
        heading: payload.title,
        headingAr: payload.titleAr,
        reason: payload.body,
        reasonAr: payload.bodyAr,
        instanceName: payload.instanceName,
        currentStage: payload.currentStage,
        statusPageUrl: payload.statusPageUrl,
        language,
      }, {
        delay: 0, // Digest worker picks up periodically
      }).catch(() => {});
    }
  }
}

// ─── Convenience functions for each trigger ─────────────────

export async function notifyNodeActive(
  prisma: PrismaClient,
  assigneeId: string,
  nodeLabel: string,
  nodeLabelAr: string | undefined,
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  await sendProcessNotification(prisma, {
    userId: assigneeId,
    type: "form_process_node_active",
    title: `Action needed: ${nodeLabel}`,
    titleAr: nodeLabelAr ? `مطلوب إجراء: ${nodeLabelAr}` : undefined,
    body: `You have a step to complete in "${instanceName}".`,
    bodyAr: `لديك خطوة لإكمالها في "${instanceName}".`,
    instanceId,
    instanceName,
    currentStage: nodeLabel,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
    data: { nodeRef: nodeLabel },
  });
}

export async function notifyNodeStale(
  prisma: PrismaClient,
  originalSubmitterId: string,
  nodeLabel: string,
  nodeLabelAr: string | undefined,
  rejectorComment: string | undefined,
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  const reason = rejectorComment
    ? `Your ${nodeLabel} submission needs revision because: "${rejectorComment}"`
    : `Your ${nodeLabel} submission needs revision.`;
  const reasonAr = rejectorComment
    ? `تحتاج مساهمتك في ${nodeLabelAr ?? nodeLabel} إلى مراجعة: "${rejectorComment}"`
    : `تحتاج مساهمتك في ${nodeLabelAr ?? nodeLabel} إلى مراجعة.`;

  await sendProcessNotification(prisma, {
    userId: originalSubmitterId,
    type: "form_process_revision_needed",
    title: `Revision requested: ${nodeLabel}`,
    titleAr: `مراجعة مطلوبة: ${nodeLabelAr ?? nodeLabel}`,
    body: reason,
    bodyAr: reasonAr,
    instanceId,
    instanceName,
    currentStage: nodeLabel,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
  });
}

export async function notifySlaMilestone(
  prisma: PrismaClient,
  responsibleUserId: string,
  milestone: number, // 50, 75, or 100
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  const isOverdue = milestone >= 100;
  await sendProcessNotification(prisma, {
    userId: responsibleUserId,
    type: "form_process_sla_alert",
    title: isOverdue ? `SLA overdue: ${instanceName}` : `SLA at ${milestone}%: ${instanceName}`,
    titleAr: isOverdue ? `تجاوز المهلة: ${instanceName}` : `المهلة ${milestone}%: ${instanceName}`,
    body: isOverdue
      ? `"${instanceName}" has exceeded its SLA deadline.`
      : `"${instanceName}" has consumed ${milestone}% of its SLA time.`,
    bodyAr: isOverdue
      ? `"${instanceName}" تجاوزت المهلة الزمنية المحددة.`
      : `"${instanceName}" استهلكت ${milestone}% من المهلة الزمنية.`,
    instanceId,
    instanceName,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
  });
}

// ─── New SLA escalation primitives (used by 80/100/150 policy) ──

/**
 * 80%-tier reminder fired at the active node's assignee — "you're nearing the
 * SLA window for the step you own". Reuses the standard process-notification
 * channel routing so a user can still opt into in-app-only / email-only.
 */
export async function notifySlaApproaching(
  prisma: PrismaClient,
  assigneeId: string,
  thresholdPct: number,
  nodeLabel: string,
  nodeLabelAr: string | undefined,
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  await sendProcessNotification(prisma, {
    userId: assigneeId,
    type: "form_process_sla_approaching",
    title: `Approaching SLA (${thresholdPct}%): ${instanceName}`,
    titleAr: `اقتراب المهلة (${thresholdPct}%): ${instanceName}`,
    body: `"${nodeLabel}" is the active step on "${instanceName}" — please complete it before the SLA window closes.`,
    bodyAr: `"${nodeLabelAr ?? nodeLabel}" هي الخطوة النشطة على "${instanceName}" — يرجى إكمالها قبل انتهاء المهلة.`,
    instanceId,
    instanceName,
    currentStage: nodeLabel,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
    data: { sla: { thresholdPct, kind: "approaching" } },
  });
}

/**
 * 100%-tier escalation fired at the template's responsible user. Body explicitly
 * names the active assignee and the status-page URL — the responsible user uses
 * that page to reassign or admin-override the transition.
 */
export async function notifySlaEscalation(
  prisma: PrismaClient,
  responsibleUserId: string,
  thresholdPct: number,
  blockingNodes: { label: string; assigneeName?: string | null }[],
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  const summary = blockingNodes
    .map(n => `"${n.label}"${n.assigneeName ? ` (waiting on ${n.assigneeName})` : ""}`)
    .join(", ");
  await sendProcessNotification(prisma, {
    userId: responsibleUserId,
    type: "form_process_sla_escalated",
    title: `SLA exceeded (${thresholdPct}%): ${instanceName}`,
    titleAr: `تجاوز المهلة (${thresholdPct}%): ${instanceName}`,
    body: `"${instanceName}" is past its SLA. Blocking step(s): ${summary}. Open the status page to reassign or push it forward.`,
    bodyAr: `"${instanceName}" تجاوز المهلة. الخطوات المعلقة: ${summary}. افتح صفحة الحالة لإعادة التعيين أو دفعها للأمام.`,
    instanceId,
    instanceName,
    currentStage: blockingNodes[0]?.label,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
    data: { sla: { thresholdPct, kind: "escalated", blockingNodes } },
  });
}

/**
 * 150%-tier flag fired alongside the instance.status update to SLA_BREACHED.
 * The status flip is the durable signal — the dashboard widget reads from there;
 * this notification makes sure the responsible user knows it landed on the
 * at-risk dashboard.
 */
export async function notifySlaBreached(
  prisma: PrismaClient,
  responsibleUserId: string,
  thresholdPct: number,
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  await sendProcessNotification(prisma, {
    userId: responsibleUserId,
    type: "form_process_sla_breached",
    title: `SLA BREACHED (${thresholdPct}%): ${instanceName}`,
    titleAr: `خرق المهلة (${thresholdPct}%): ${instanceName}`,
    body: `"${instanceName}" has breached its SLA budget at ${thresholdPct}% — flagged on the workspace at-risk dashboard.`,
    bodyAr: `"${instanceName}" خرق ميزانية المهلة عند ${thresholdPct}% — تم وضع علامة عليه في لوحة المخاطر للمساحة.`,
    instanceId,
    instanceName,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
    data: { sla: { thresholdPct, kind: "breached" } },
  });
}

export async function notifyInstanceComplete(
  prisma: PrismaClient,
  triggeringUserId: string,
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  await sendProcessNotification(prisma, {
    userId: triggeringUserId,
    type: "form_process_completed",
    title: `Process completed: ${instanceName}`,
    titleAr: `اكتمل العملية: ${instanceName}`,
    body: `"${instanceName}" has been completed successfully.`,
    bodyAr: `"${instanceName}" اكتملت بنجاح.`,
    instanceId,
    instanceName,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
  });
}

export async function notifyInstanceBlocked(
  prisma: PrismaClient,
  responsibleUserId: string,
  blockedNodes: { ref: string; reason: string }[],
  instanceId: string,
  instanceName: string,
  workspaceSlug: string,
): Promise<void> {
  const reasons = blockedNodes.map(n => `${n.ref}: ${n.reason}`).join("; ");
  await sendProcessNotification(prisma, {
    userId: responsibleUserId,
    type: "form_process_blocked",
    title: `Process blocked: ${instanceName}`,
    titleAr: `عملية متوقفة: ${instanceName}`,
    body: `Blocked — unresolved owner: ${reasons}`,
    bodyAr: `متوقف — مالك غير محدد: ${reasons}`,
    instanceId,
    instanceName,
    statusPageUrl: buildStatusPageUrl(workspaceSlug, instanceId),
  });
}
