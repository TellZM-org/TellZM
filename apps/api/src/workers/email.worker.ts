import { createElement } from "react";
import { render } from "@react-email/components";
import { TaskAssignedEmail } from "../emails/TaskAssigned.js";
import { TaskDueSoonEmail } from "../emails/TaskDueSoon.js";
import { CommentMentionEmail } from "../emails/CommentMention.js";
import { WorkflowTriggeredEmail } from "../emails/WorkflowTriggered.js";
import { WorkspaceInviteEmail } from "../emails/WorkspaceInvite.js";
import { WelcomeEmail } from "../emails/Welcome.js";
import { ProcessNotificationEmail } from "../emails/ProcessNotification.js";
import { GenericNotificationEmail } from "../emails/GenericNotification.js";
import { tryEditionEmailRender } from "../lib/email-edition-renderers.js";
import { createWorker } from "../lib/worker-factory.js";
import { prisma } from "@axon/db";
import {
  isEssentialEmail,
  NOTIFICATION_TYPE_BY_KEY,
  type EmailCategory,
} from "@axon/shared-types";
import {
  shouldSendEmail,
  unsubscribeTokenFor,
  unsubscribeUrlFor,
  unsubscribedPageUrlFor,
} from "../services/email/suppression.service.js";
import { whoMayBeTold, type NotificationAbout } from "../services/notification-about.js";
import { mailNeeds, resolveFromAddress, sendMail } from "../services/mail/transport.js";

type TaskAssignedData = {
  type: "task_assigned";
  to: string | string[];
  taskTitle: string;
  projectName: string;
  assignerName: string;
  taskUrl: string;
};

type TaskDueSoonData = {
  type: "task_due_soon";
  to: string | string[];
  taskTitle: string;
  projectName: string;
  daysRemaining: number;
  taskUrl: string;
};

type CommentMentionData = {
  type: "comment_mention";
  to: string | string[];
  commenterName: string;
  commentExcerpt: string;
  taskTitle: string;
  taskUrl: string;
};

type WorkflowTriggeredData = {
  type: "workflow_triggered";
  to: string | string[];
  workflowName: string;
  taskTitle: string;
  actionSummary: string;
  taskUrl: string;
};

type WorkspaceInviteData = {
  type: "workspace_invite";
  to: string | string[];
  inviterName: string;
  workspaceName: string;
  joinUrl: string;
};

/**
 * Company invites reuse the invite template — the copy ("invited you to join X
 * on Tellzm") reads the same for a company — but carry their own job type so
 * the queue and logs say what actually happened.
 */
type CompanyInviteData = {
  type: "company_invite";
  to: string | string[];
  inviterName: string;
  companyName: string;
  joinUrl: string;
};

type ProcessNotificationData = {
  type: "process_notification";
  to: string | string[];
  heading: string;
  headingAr?: string;
  reason: string;
  reasonAr?: string;
  instanceName: string;
  currentStage?: string;
  statusPageUrl: string;
  language?: "en" | "ar";
};

/** One-time welcome for a brand-new account (spec 078 T149). */
type WelcomeData = {
  type: "account.welcome";
  to: string | string[];
  firstName?: string | null;
  appUrl: string;
  supportEmail?: string | null;
  /** Carried so the send-time suppression gate can re-check opt-out (phase 9). */
  userId?: string;
};

/**
 * The six billing lifecycle notices (spec 078 T153, research R38) share one
 * plain template. Wording comes from the dispatcher (already resolved against
 * any workspace message-template override); the company name and the billing
 * link ride in `data`.
 */
const BILLING_NOTICE_TYPES = [
  "billing.subscription_started",
  "billing.plan_changed",
  "billing.cancellation_scheduled",
  "billing.subscription_ended",
  "billing.seat_quantity_changed",
  "billing.grace_ending",
  "billing.discount_ending",
  // Run-time pauses (spec 078 phase 10, T163/T167) — same plain template.
  "billing.automation_paused",
  "billing.automation_limit_refused",
] as const;

type BillingNoticeType = (typeof BILLING_NOTICE_TYPES)[number];

type BillingNoticeData = {
  type: BillingNoticeType;
  to: string | string[];
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
};

/**
 * Contact-form mail to the support inbox (spec 078 T178). Queued by
 * contact.service.ts; the visitor's address is Reply-To ONLY — the From is
 * always the platform address, never the sender's.
 */
type ContactSupportData = {
  type: "support.contact";
  to: string;
  replyTo: string;
  senderName: string;
  subject: string;
  message: string;
};

type EmailJobData =
  | TaskAssignedData
  | TaskDueSoonData
  | CommentMentionData
  | WorkflowTriggeredData
  | WorkspaceInviteData
  | CompanyInviteData
  | ProcessNotificationData
  | WelcomeData
  | BillingNoticeData
  | ContactSupportData;

/**
 * The email category of every bespoke job type (spec 078 phase 9, R39).
 * KEYED BY the job-type union itself: a job type added to EmailJobData
 * without an entry here is a compile error — the mapping lives next to the
 * type list by construction. The notification types ride their required
 * `category` field in shared-types (NOTIFICATION_TYPES); a generic job's
 * type IS a notification type key.
 */
const EMAIL_JOB_CATEGORIES: Record<EmailJobData["type"], EmailCategory> = {
  task_assigned: "work",
  task_due_soon: "work",
  comment_mention: "work",
  workflow_triggered: "work",
  workspace_invite: "membership",
  company_invite: "membership",
  process_notification: "process",
  "account.welcome": "system",
  "support.contact": "system",
  "billing.subscription_started": "billing",
  "billing.plan_changed": "billing",
  "billing.cancellation_scheduled": "billing",
  "billing.subscription_ended": "billing",
  "billing.seat_quantity_changed": "billing",
  "billing.grace_ending": "billing",
  "billing.discount_ending": "billing",
  "billing.automation_paused": "billing",
  "billing.automation_limit_refused": "billing",
};

/** The category of any job on this queue (bespoke mapping or notification
 *  catalogue; an unknown generic type defaults to non-essential system). */
export function emailCategoryForJob(data: AnyEmailJob): EmailCategory {
  if (hasBespokeTemplate(data)) return EMAIL_JOB_CATEGORIES[data.type];
  return NOTIFICATION_TYPE_BY_KEY[data.type]?.category ?? "system";
}

/**
 * Shape enqueued by the notification dispatcher for any type that has no
 * bespoke email design — `type` is the notification type key and the wording
 * has already been resolved against the workspace's message template.
 */
type GenericNotificationData = {
  type: string;
  to: string | string[];
  /** Recipient user id — enqueued by the dispatcher since phase 9 so the
   *  send-time suppression gate can re-check opt-out. */
  userId?: string;
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
};

/**
 * Every job on the queue optionally carries the recipient's user id — the
 * suppression gate reads it (demo + opt-out re-check at send time, phase 9).
 * An intersection rather than extra fields per member: the same payload key,
 * typed once.
 */
type AnyEmailJob = (EmailJobData | GenericNotificationData) & {
  userId?: string;
  /** What the mail is about (spec 086). Absent in jobs of an older release and in mails that are about nothing closable. */
  about?: NotificationAbout;
};

const BESPOKE_TYPES = new Set<string>([
  "task_assigned",
  "task_due_soon",
  "comment_mention",
  "workflow_triggered",
  "workspace_invite",
  "company_invite",
  "process_notification",
  "account.welcome",
  "support.contact",
  ...BILLING_NOTICE_TYPES,
]);

function hasBespokeTemplate(data: AnyEmailJob): data is EmailJobData {
  return BESPOKE_TYPES.has(data.type);
}

/** Narrow the contact job out of the queue's payload union (078 T178). */
function isContactSupportData(data: AnyEmailJob): data is ContactSupportData {
  return data.type === "support.contact";
}

function renderGenericEmail(data: GenericNotificationData): {
  subject: string;
  html: Promise<string>;
} {
  const payload = data.data ?? {};
  const url = typeof payload["url"] === "string" ? payload["url"] : undefined;
  const context = typeof payload["spaceName"] === "string" ? payload["spaceName"] : undefined;
  const subject = data.title?.trim() || "You have a new notification";
  return {
    subject,
    html: render(
      createElement(GenericNotificationEmail, {
        heading: subject,
        body: data.body,
        context,
        actionUrl: url,
      }),
    ),
  };
}

function renderEmail(data: EmailJobData): { subject: string; html: Promise<string> } {
  const editionRendered = tryEditionEmailRender(data);
  if (editionRendered) return editionRendered;

  switch (data.type) {
    case "task_assigned":
      return {
        subject: `${data.assignerName} assigned you to "${data.taskTitle}"`,
        html: render(
          createElement(TaskAssignedEmail, {
            taskTitle: data.taskTitle,
            projectName: data.projectName,
            assignerName: data.assignerName,
            taskUrl: data.taskUrl,
          }),
        ),
      };

    case "task_due_soon":
      return {
        subject: `${data.taskTitle} is due in ${data.daysRemaining} day${data.daysRemaining === 1 ? "" : "s"}`,
        html: render(
          createElement(TaskDueSoonEmail, {
            taskTitle: data.taskTitle,
            projectName: data.projectName,
            daysRemaining: data.daysRemaining,
            taskUrl: data.taskUrl,
          }),
        ),
      };

    case "comment_mention":
      return {
        subject: `${data.commenterName} mentioned you on "${data.taskTitle}"`,
        html: render(
          createElement(CommentMentionEmail, {
            commenterName: data.commenterName,
            commentExcerpt: data.commentExcerpt,
            taskTitle: data.taskTitle,
            taskUrl: data.taskUrl,
          }),
        ),
      };

    case "workflow_triggered":
      return {
        subject: `${data.workflowName} ran on "${data.taskTitle}"`,
        html: render(
          createElement(WorkflowTriggeredEmail, {
            workflowName: data.workflowName,
            taskTitle: data.taskTitle,
            actionSummary: data.actionSummary,
            taskUrl: data.taskUrl,
          }),
        ),
      };

    case "company_invite":
      return {
        subject: `You've been invited to ${data.companyName}`,
        html: Promise.resolve(
          renderWorkspaceInviteHtml({
            inviterName: data.inviterName,
            workspaceName: data.companyName,
            joinUrl: data.joinUrl,
          }),
        ),
      };

    case "workspace_invite":
      return {
        subject: `You've been invited to ${data.workspaceName}`,
        html: Promise.resolve(
          renderWorkspaceInviteHtml({
            inviterName: data.inviterName,
            workspaceName: data.workspaceName,
            joinUrl: data.joinUrl,
          }),
        ),
      };

    case "process_notification":
      return {
        subject: data.heading,
        html: render(
          createElement(ProcessNotificationEmail, {
            heading: data.heading,
            headingAr: data.headingAr,
            reason: data.reason,
            reasonAr: data.reasonAr,
            instanceName: data.instanceName,
            currentStage: data.currentStage,
            statusPageUrl: data.statusPageUrl,
            language: data.language,
          }),
        ),
      };

    case "account.welcome":
      return {
        subject: "Welcome to TellZM",
        html: render(
          createElement(WelcomeEmail, {
            appUrl: data.appUrl,
            supportEmail: data.supportEmail ?? null,
            firstName: data.firstName ?? null,
          }),
        ),
      };

    default:
      throw new Error(`No email renderer registered for type "${data.type}"`);
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The unsubscribe footer appended to every NON-essential email's body
 * (spec 078 phase 9, T154). Essential mail — billing, security and the
 * transactional invites — carries no footer and no List-Unsubscribe headers.
 */
export function appendUnsubscribeFooter(html: string, unsubscribeUrl: string): string {
  const url = escapeHtml(unsubscribeUrl);
  const footer =
    `<div style="margin:24px 0 0 0;padding:16px 0 0 0;border-top:1px solid #2E2E2E;font-size:12px;line-height:1.5;color:#888884;">` +
    `You are receiving this because you have a TellZM account. ` +
    `<a href="${url}" style="color:#888884;">Unsubscribe from these emails</a>.` +
    `Billing and security notices still get delivered.</div>`;
  if (html.includes("</body>")) {
    return html.replace("</body>", `${footer}</body>`);
  }
  return `${html}${footer}`;
}

function renderWorkspaceInviteHtml(props: {
  inviterName: string;
  workspaceName: string;
  joinUrl: string;
}): string {
  const inviter = escapeHtml(props.inviterName);
  const workspace = escapeHtml(props.workspaceName);
  const joinUrl = escapeHtml(props.joinUrl);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>You've been invited</title>
</head>
<body style="margin:0;padding:0;background-color:#0F0F0F;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#F2F2F0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0F0F0F;">
  <tr>
    <td align="center" style="padding:40px 20px;">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#1A1A1A;border:1px solid #2E2E2E;border-radius:8px;">
        <tr>
          <td style="padding:40px 32px;">
            <h1 style="margin:0 0 12px 0;font-size:22px;font-weight:600;color:#F2F2F0;letter-spacing:-0.01em;">You've been invited</h1>
            <p style="margin:0 0 8px 0;font-size:14px;line-height:1.6;color:#888884;">
              ${inviter} invited you to join <strong style="color:#F2F2F0;font-weight:600;">${workspace}</strong> on TellZM.
            </p>
            <p style="margin:0 0 28px 0;font-size:14px;line-height:1.6;color:#888884;">
              Accept the invitation to start collaborating.
            </p>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" bgcolor="#7C6FF7" style="border-radius:6px;">
                  <a href="${joinUrl}" target="_blank" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:500;color:#ffffff;text-decoration:none;border-radius:6px;">Join workspace</a>
                </td>
              </tr>
            </table>
            <hr style="border:none;border-top:1px solid #2E2E2E;margin:32px 0;">
            <p style="margin:0;font-size:12px;color:#888884;">
              TellZM — Projects that think like you do.
            </p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

const worker = createWorker(
  "emails",
  async (job) => {
    return processEmailJob(job.data as AnyEmailJob);
  },
  {
    concurrency: 3,
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 200 },
    limiter: {
      max: 10,
      duration: 1000, // max 10 emails per second
    },
  },
);

export type ProcessedEmailResult = {
  sent: boolean;
  /** Present when the send-time suppression gate stopped the job. */
  skipped?: string;
  recipients?: string[];
};

/**
 * The worker's send path, split from the BullMQ handler so the suppression
 * gate is testable directly. EVERY job on the queue passes through
 * `shouldSendEmail` here — including the invite and welcome emails that
 * bypass the notification dispatcher — so an address on the suppression
 * list and an opt-out recorded after the job was queued are both stopped
 * at send time (spec 078 phase 9, T154).
 */
export async function processEmailJob(data: AnyEmailJob): Promise<ProcessedEmailResult> {
  // Fail the job loudly so the caller sees a clear error in logs and
  // the BullMQ dashboard — previously this was a silent skip which
  // made misconfiguration invisible.
  const needs = mailNeeds();
  if (needs) throw new Error(`Email NOT sent: set ${needs} on the API service and restart it.`);

  // ─── Send-time suppression gate (phase 9, R39) ───
  // Fan-outs are filtered per recipient: one suppressed address never
  // blocks the others, and a job whose every recipient is stopped completes
  // as "skipped" rather than retrying forever.
  const category = emailCategoryForJob(data);
  const jobUserId = typeof data.userId === "string" ? data.userId : undefined;
  if (data.about && jobUserId && !(await whoMayBeTold(prisma, [jobUserId], data.about)).has(jobUserId)) {
    // eslint-disable-next-line no-console
    console.info(`[email-worker] not sending ${data.type}: the person can no longer open what it is about`);
    return { sent: false, skipped: "closed", recipients: [] };
  }
  const candidates = Array.isArray(data.to) ? data.to : [data.to];
  const recipients: string[] = [];
  let skipped: string | undefined;
  for (const recipient of candidates) {
    const decision = await shouldSendEmail(prisma, {
      userId: jobUserId,
      email: recipient,
      category,
      type: data.type,
    });
    if (decision.send) {
      recipients.push(recipient);
    } else {
      skipped = decision.reason;
    }
  }
  if (recipients.length === 0) {
    // eslint-disable-next-line no-console
    console.info(
      `[email-worker] not sending ${data.type}: suppressed (${skipped ?? "no recipient"})`,
    );
    return { sent: false, skipped, recipients: [] };
  }

  const { subject, html } = hasBespokeTemplate(data)
    ? renderEmail(data)
    : renderGenericEmail(data);
  let htmlString = await html;

  // ─── Unsubscribe footer + List-Unsubscribe headers (phase 9, T154) ───
  // Non-essential mail only: billing, security and the transactional
  // invites carry neither.
  let headers: Record<string, string> | undefined;
  if (!isEssentialEmail({ category, type: data.type }) && jobUserId) {
    const token = unsubscribeTokenFor(jobUserId, category);
    if (token) {
      // The link a person clicks goes to the web confirmation page, which
      // asks before it changes anything (a mail scanner that follows links
      // must not unsubscribe anyone). The one-click header needs an address
      // that accepts POST — the API — and is sent only when the API origin
      // is known; otherwise the header carries the page link alone.
      const pageUrl = unsubscribedPageUrlFor(token);
      const oneClickUrl = unsubscribeUrlFor(token);
      htmlString = appendUnsubscribeFooter(htmlString, pageUrl);
      headers = oneClickUrl
        ? {
            "List-Unsubscribe": `<${oneClickUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          }
        : { "List-Unsubscribe": `<${pageUrl}>` };
    }
  }

  // eslint-disable-next-line no-console
  console.log(
    `[email-worker] sending ${data.type} to ${recipients.length} recipient(s) from ${resolveFromAddress()}`,
  );

  const id = await sendMail({
    to: recipients,
    subject,
    html: htmlString,
    // Contact mail (078 T178): the visitor's address goes in Reply-To, so a
    // reply in the mail client answers the person — the From stays ours.
    ...(isContactSupportData(data) ? { replyTo: data.replyTo } : {}),
    ...(headers ? { headers } : {}),
  });

  // eslint-disable-next-line no-console
  console.log(`[email-worker] delivered to ${recipients.length} recipient(s) (id=${id})`);
  return { sent: true, recipients };
}

// Retry visibility: the failure report (job name, id, attempt) moved to the
// worker factory (T101); completed logging stays here.
worker.on("completed", (job) => {
  console.log(`[email-worker] Job ${job.id ?? "unknown"} completed`);
});

export { worker as emailWorker };
