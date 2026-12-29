import { z } from "zod";

export const ListNotificationsSchema = z.object({
  unreadOnly: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
});
export type ListNotificationsInput = z.output<typeof ListNotificationsSchema>;

export type NotificationDTO = {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string | null;
  data: unknown;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
};

export type NotificationsListMeta = {
  nextCursor?: string;
  unreadCount: number;
};

// ─── Communication channels (centralized notification system) ──

export const CHANNEL_KEYS = ["email", "in_app", "slack", "whatsapp", "sms", "webhook", "push"] as const;
export type ChannelKey = (typeof CHANNEL_KEYS)[number];

export const UpdateChannelSchema = z.object({
  isEnabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type UpdateChannelInput = z.infer<typeof UpdateChannelSchema>;

// ─── Per-channel config field schemas (for the admin UI) ────
// The runtime config blob on CommunicationChannel.config is freeform JSON.
// These schemas tell the admin form what named fields to render per channel —
// labels, help text, secret masking — so super admins fill in *fields* instead
// of editing raw JSON.

export type ChannelConfigField = {
  key: string;
  label: string;
  type: "text" | "url" | "secret" | "select" | "textarea" | "boolean" | "number";
  required?: boolean;
  placeholder?: string;
  helpText?: string;
  /** When true, the value is masked in the form and excluded from list reads. */
  secret?: boolean;
  /** For type === "select". */
  options?: Array<{ value: string; label: string }>;
};

export type ChannelConfigSchema = {
  /** Top-of-form note shown above the fields. */
  intro?: string;
  fields: ChannelConfigField[];
};

export const CHANNEL_CONFIG_SCHEMAS: Record<ChannelKey, ChannelConfigSchema> = {
  email: {
    intro:
      "The installation's settings say how mail is sent: SMTP_HOST and EMAIL_FROM for any mail server, or RESEND_API_KEY for Resend. Nothing about it is stored here.",
    fields: [],
  },

  in_app: {
    intro: "In-app notifications use the Notification table — no extra configuration needed.",
    fields: [],
  },

  slack: {
    intro: "Send messages via a Slack incoming webhook. Create one at api.slack.com/apps → Incoming Webhooks.",
    fields: [
      { key: "webhookUrl", label: "Incoming webhook URL", type: "url", required: true, secret: true, placeholder: "https://hooks.slack.com/services/T0…/B0…/…" },
      { key: "defaultChannel", label: "Default channel", type: "text", placeholder: "#notifications", helpText: "Override the webhook's default channel (optional)." },
      { key: "username", label: "Bot display name", type: "text", placeholder: "TellZM" },
      { key: "iconEmoji", label: "Icon emoji", type: "text", placeholder: ":bell:" },
    ],
  },

  whatsapp: {
    intro: "Send WhatsApp messages via MyAlice.ai, Meta's Cloud API, or Twilio. Recipients must have opted in. Fill in only the fields that match your selected provider — the others are ignored.",
    fields: [
      {
        key: "provider",
        label: "Provider",
        type: "select",
        required: true,
        options: [
          { value: "myalice", label: "MyAlice.ai" },
          { value: "cloud_api", label: "Meta Cloud API" },
          { value: "twilio", label: "Twilio" },
        ],
      },
      // MyAlice.ai
      { key: "myaliceApiKey", label: "MyAlice API key", type: "secret", secret: true, placeholder: "Bearer token from MyAlice dashboard", helpText: "MyAlice only. Generated under Settings → API Keys." },
      { key: "myaliceProjectId", label: "MyAlice project ID", type: "text", placeholder: "prj_…", helpText: "MyAlice only. The project (workspace) ID inside MyAlice." },
      { key: "myaliceChannelId", label: "MyAlice channel ID", type: "text", placeholder: "channel_…", helpText: "MyAlice only. The connected WhatsApp channel under your project." },
      { key: "myaliceDefaultTemplate", label: "Default template name", type: "text", placeholder: "tellzm_notification", helpText: "MyAlice only. Optional pre-approved template used when sending notifications outside the 24h session window." },
      { key: "myaliceBaseUrl", label: "MyAlice base URL", type: "url", placeholder: "https://api.myalice.ai", helpText: "MyAlice only. Override only if you're on a self-hosted endpoint." },
      // Meta Cloud API
      { key: "phoneNumberId", label: "Phone number ID", type: "text", helpText: "Cloud API only. WhatsApp Business phone number ID from Meta." },
      { key: "accessToken", label: "Cloud API access token", type: "secret", secret: true, helpText: "Cloud API only." },
      // Twilio
      { key: "accountSid", label: "Twilio account SID", type: "text", helpText: "Twilio only — leave empty for the others." },
      { key: "authToken", label: "Twilio auth token", type: "secret", secret: true, helpText: "Twilio only." },
      { key: "fromNumber", label: "Twilio from number", type: "text", placeholder: "+15551234567", helpText: "Twilio only. E.164 format." },
    ],
  },

  sms: {
    intro: "Outbound SMS via Twilio (or any compatible provider).",
    fields: [
      { key: "accountSid", label: "Account SID", type: "text", required: true, placeholder: "ACxxxxxxxxxxxxxxxx" },
      { key: "authToken", label: "Auth token", type: "secret", required: true, secret: true },
      { key: "fromNumber", label: "From number", type: "text", required: true, placeholder: "+15551234567", helpText: "E.164 format." },
      { key: "messagingServiceSid", label: "Messaging Service SID", type: "text", placeholder: "MGxxxxxxxxxxxxxxxx", helpText: "Optional — alternative to from-number." },
    ],
  },

  webhook: {
    intro: "POST a JSON payload to a custom URL whenever a workspace's notification rule selects this channel.",
    fields: [
      { key: "url", label: "Default URL", type: "url", placeholder: "https://example.com/notify", helpText: "Workspaces can override this per-rule in their settings." },
      { key: "secret", label: "HMAC signing secret", type: "secret", secret: true, helpText: "Sent as X-Tellzm-Signature header so receivers can verify the payload." },
      { key: "method", label: "HTTP method", type: "select", options: [{ value: "POST", label: "POST" }, { value: "PUT", label: "PUT" }] },
      { key: "timeoutMs", label: "Timeout (ms)", type: "number", placeholder: "5000" },
    ],
  },

  push: {
    intro: "Web Push (browser) and mobile push delivery. Requires VAPID keys for web; FCM/APNs creds for mobile.",
    fields: [
      { key: "vapidSubject", label: "VAPID subject", type: "text", placeholder: "mailto:you@example.com", helpText: "Required for web push; an email or HTTPS URL." },
      { key: "vapidPublicKey", label: "VAPID public key", type: "text" },
      { key: "vapidPrivateKey", label: "VAPID private key", type: "secret", secret: true },
      { key: "fcmServerKey", label: "FCM server key", type: "secret", secret: true, helpText: "Optional — for Android / mobile pushes." },
    ],
  },
};

// ─── Notification type catalogue ─────────────────────────────
// Stable code-level registry: every event the app can fire. The dispatcher
// reads `defaultChannels` when a workspace has no rule for a type, and the
// settings UI lists these as the rows the workspace admin can configure.
//
// `category` doubles as the EMAIL category (spec 078 phase 9, R39): the
// EmailCategory union is derived from this field's type, so a notification
// type added here WITHOUT a category is a compile error — the mapping lives
// next to the type list by construction. The email job types (the queue
// payloads in apps/api/src/workers/email.worker.ts) carry the same compile-
// time requirement through a Record<EmailJobType, EmailCategory> mapping
// declared beside that union.

export type NotificationCategory = "work" | "process" | "membership" | "system" | "billing" | "security";

/**
 * Email category for opt-out and suppression (spec 078 phase 9, R39).
 * Same union as NotificationCategory — every notification type maps to
 * exactly one email category through its required `category` field.
 */
export type EmailCategory = NotificationCategory;

export const EMAIL_CATEGORIES: readonly EmailCategory[] = [
  "work",
  "process",
  "membership",
  "system",
  "billing",
  "security",
];

/**
 * Categories whose mail is essential and ignores opt-out (research R39:
 * "Billing and security notices ignore opt-out"): money events and
 * security/policy notices (`legal.policy_update`, `system.sole_owner_promoted`).
 */
export const ESSENTIAL_EMAIL_CATEGORIES: readonly EmailCategory[] = ["billing", "security"];

/** The categories a user may unsubscribe from. */
export const OPT_OUT_ABLE_EMAIL_CATEGORIES: readonly EmailCategory[] = [
  "work",
  "process",
  "membership",
  "system",
];

/** User preference key holding the opted-out categories (data-model.md). */
export const EMAIL_OPT_OUT_PREFERENCE_KEY = "email.optOut";

/**
 * Notification / email-job TYPES that are transactional account mail and
 * ignore opt-out beyond their category: the invite emails (sent because
 * someone asked for the recipient to join). The welcome email is NOT here —
 * it is non-essential.
 */
export const ESSENTIAL_EMAIL_TYPES: readonly string[] = ["workspace_invite", "company_invite"];

export function isEssentialEmailCategory(category: EmailCategory): boolean {
  return (ESSENTIAL_EMAIL_CATEGORIES as readonly string[]).includes(category);
}

/** Essential = an essential category (billing/security) or an invite type. */
export function isEssentialEmail(args: { category: EmailCategory; type?: string | null }): boolean {
  if (args.type !== undefined && args.type !== null && (ESSENTIAL_EMAIL_TYPES as readonly string[]).includes(args.type)) {
    return true;
  }
  return isEssentialEmailCategory(args.category);
}

/**
 * The stored shape of the `email.optOut` preference: only opt-out-able
 * categories. Essential categories are rejected HERE — the generic
 * PUT /user-preferences/:key route runs well-known values through this
 * validator, so a person cannot opt out of billing or security through it —
 * and filtered again on read (suppression.service) as defence in depth.
 */
export const EmailOptOutPreferenceSchema = z
  .array(z.enum(OPT_OUT_ABLE_EMAIL_CATEGORIES as [EmailCategory, ...EmailCategory[]]))
  .max(EMAIL_CATEGORIES.length);

export type EmailOptOutPreference = EmailCategory[];

/** Body of PUT /users/me/email-preferences (contracts/api-changes.md). */
export const UpdateEmailPreferencesSchema = z.object({
  optOut: EmailOptOutPreferenceSchema,
});
export type UpdateEmailPreferencesInput = z.infer<typeof UpdateEmailPreferencesSchema>;

export type NotificationTypeDef = {
  key: string;
  name: string;
  description: string;
  category: NotificationCategory;
  defaultChannels: ChannelKey[];
};

export const NOTIFICATION_TYPES: NotificationTypeDef[] = [
  // Work / tasks
  { key: "task_assigned",                    name: "Task assigned",          description: "Someone assigned you a task in a project.",                  category: "work",       defaultChannels: ["in_app"] },
  { key: "task_due_soon",                    name: "Task due soon",          description: "A task assigned to you is due within 24 hours.",             category: "work",       defaultChannels: ["in_app"] },
  { key: "task_overdue",                     name: "Task overdue",           description: "A task assigned to you is past its due date.",               category: "work",       defaultChannels: ["in_app", "email"] },
  { key: "comment_mention",                  name: "Mention in comment",     description: "Someone mentioned you in a comment.",                        category: "work",       defaultChannels: ["in_app", "email"] },
  // Task followers (watchers in code; spec 080, T120, R17 D1): a task you follow changed status or assignee, or got a comment. In-app by default.
  { key: "task.watched_update",              name: "Followed task updated",  description: "A task you follow changed status or assignee, or got a new comment (not your own change).", category: "work", defaultChannels: ["in_app"] },
  // Spaces
  { key: "space_entry_assigned",             name: "Space post assigned",    description: "You were assigned on a space post.",                         category: "work",       defaultChannels: ["in_app", "email"] },
  { key: "space_entry_updated",              name: "Space post updated",     description: "A space post you're assigned to, authored, or follow changed.", category: "work",     defaultChannels: ["in_app", "email"] },
  { key: "space_comment_added",              name: "Comment on space post",  description: "Someone commented on a space post you're involved with.",    category: "work",       defaultChannels: ["in_app", "email"] },
  { key: "space_mention",                    name: "Mention in a space",     description: "Someone mentioned you in a space post comment.",             category: "work",       defaultChannels: ["in_app", "email"] },
  // Forms
  { key: "form.action_stopped",              name: "Form action stopped",    description: "An action of a form you made or own stopped: the person who saved it lost the role in its space (at most once a week per action).", category: "work", defaultChannels: ["in_app"] },
  // Apps
  { key: "app.step_stopped",                 name: "App step stopped",       description: "A step of an app you made or changed stopped: a person behind it lost a right (at most once a week per step).", category: "work", defaultChannels: ["in_app"] },
  // Process engine
  { key: "form_process_node_active",         name: "Process stage assigned", description: "A form-process stage is now waiting for your input.",        category: "process",    defaultChannels: ["in_app", "email"] },
  { key: "form_process_node_stale",          name: "Process stage stale",    description: "A stage you submitted was reopened for revision.",           category: "process",    defaultChannels: ["in_app"] },
  { key: "form_process_instance_complete",   name: "Process completed",      description: "A process instance you triggered has finished.",             category: "process",    defaultChannels: ["in_app"] },
  { key: "form_process_instance_blocked",    name: "Process blocked",        description: "A process you own is blocked (no path forward / no owner).", category: "process",    defaultChannels: ["in_app", "email"] },
  { key: "form_process_sla_breach",          name: "SLA breached",           description: "A process or stage exceeded its SLA window.",                category: "process",    defaultChannels: ["in_app", "email"] },
  { key: "checklist_item_ready",             name: "Checklist item ready",   description: "A checklist item assigned to you has unblocked.",            category: "process",    defaultChannels: ["in_app"] },
  // Membership
  { key: "workspace_invite",                 name: "Workspace invite",       description: "Welcome / re-invite email to a workspace.",                  category: "membership", defaultChannels: ["email"] },
  { key: "workspace_role_changed",           name: "Role changed",           description: "Your role in a workspace was changed.",                      category: "membership", defaultChannels: ["in_app"] },
  // System
  { key: "integration_sync_failed",          name: "Integration sync failed",description: "An integration sync errored.",                               category: "system",     defaultChannels: ["in_app"] },
  { key: "integration.stopped",              name: "Integration stopped",    description: "An integration you made cannot write into a table any more: you lost the role in its space (at most once a week per table).", category: "system", defaultChannels: ["in_app"] },
  // Workflows (spec 080, T040): the notify action's message, sent to the people a rule names.
  { key: "workflow.message",                 name: "Workflow message",       description: "A workflow rule sent you a message.",                        category: "work",       defaultChannels: ["in_app"] },
  // Workflow owner notices (spec 080, R13, data-model "notification type keys"). Sent to the workflow's owner.
  { key: "workflow.run_failed",              name: "Workflow run failed",    description: "A run of one of your workflow rules failed or partly failed (at most once a day per rule).", category: "work", defaultChannels: ["in_app", "email"] },
  { key: "workflow.rule_paused",             name: "Workflow rule paused",   description: "A workflow rule was paused after 10 failed runs in a row.",  category: "work",       defaultChannels: ["in_app", "email"] },
  { key: "workflow.approval_requested",      name: "Workflow approval requested", description: "A workflow with elevated steps needs an admin's approval.", category: "work",   defaultChannels: ["in_app", "email"] },
  { key: "workflow.approval_decided",        name: "Workflow approval decided",   description: "An admin approved or rejected a workflow version you own.", category: "work",    defaultChannels: ["in_app", "email"] },
  { key: "workflow.usage_80",                name: "Workflow usage at 80%",  description: "This month's workflow runs passed 80% of the plan allowance.", category: "system",  defaultChannels: ["in_app", "email"] },
  { key: "workflow.usage_100",               name: "Workflow usage at 100%", description: "This month's workflow runs reached the plan allowance.",     category: "system",     defaultChannels: ["in_app", "email"] },
  { key: "workflow.owner_left",              name: "Workflow owner left",    description: "The owner of your workflow left the workspace; its rules are paused until it has a new owner.", category: "membership", defaultChannels: ["in_app", "email"] },
  // Ownership (spec 078 phase 8, research R35) — sent to platform admins when
  // a deleted account was the sole owner of a company or workspace that other
  // people still belong to: the longest-standing admin was promoted.
  { key: "system.sole_owner_promoted",       name: "Sole owner promoted",    description: "A deleted user's sole ownership was handed to the longest-standing admin.", category: "security", defaultChannels: ["in_app", "email"] },
  // Billing
  { key: "billing.payment_failed",           name: "Payment failed",         description: "Subscription payment failed; grace period started.",         category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.payment_recovered",        name: "Payment recovered",      description: "Subscription payment succeeded and grace period cleared.",    category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.access_restricted",        name: "Access restricted",      description: "Grace period expired without payment; plan restricted.",     category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.grant_expiring",             name: "Grant expiring soon",    description: "An admin-granted plan is about to expire.",                  category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.grant_expired",              name: "Grant expired",          description: "An admin-granted plan has expired; the company reverted.",   category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.grant_created",              name: "Grant created",          description: "An admin granted the company a paid plan.",                  category: "billing",    defaultChannels: ["in_app", "email"] },
  // Subscription lifecycle (spec 078 T153, research R38) — sent to company
  // owners when the stored subscription changes: start, plan move, scheduled
  // cancellation, end, a billed-seat change pushed to the provider, and a
  // grace period three days from its end. Billing mail is essential: it
  // ignores email opt-out.
  { key: "billing.subscription_started",     name: "Subscription started",    description: "The company's subscription became active.",                  category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.plan_changed",             name: "Plan changed",            description: "The company's subscription moved to a different plan.",      category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.cancellation_scheduled",   name: "Cancellation scheduled",  description: "The subscription is set to end at the close of the period.", category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.subscription_ended",       name: "Subscription ended",      description: "The company's subscription ended; it falls back to Free.",   category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.seat_quantity_changed",    name: "Seat quantity changed",   description: "The billed seat count pushed to the provider changed.",      category: "billing",    defaultChannels: ["in_app", "email"] },
  { key: "billing.grace_ending",             name: "Grace period ending",     description: "A payment is pending and the grace period ends in 3 days.",  category: "billing",    defaultChannels: ["in_app", "email"] },
  // Run-time pauses (spec 078 phase 10, T163/T167, research R27) — sent to
  // company owners when paid automation stops running because the plan no
  // longer includes the capability (once per pause period), and to an
  // automation's owner when a run is refused by a numeric plan limit (once
  // a day, with the reason and the billing link). FR-036 / FR-037.
  { key: "billing.discount_ending",          name: "Discount ending",         description: "The company's discount ends within 7 days; the notice names the full price.", category: "billing", defaultChannels: ["in_app", "email"] },
  { key: "billing.automation_paused",        name: "Automation paused",       description: "Paid automation stopped running because the company's plan no longer includes it.", category: "billing", defaultChannels: ["in_app", "email"] },
  { key: "billing.automation_limit_refused", name: "Automation hit a plan limit", description: "An automation run was refused by a plan limit; the owner is told why and where to upgrade.", category: "billing", defaultChannels: ["in_app", "email"] },
  // Legal (spec 078 T134, research R33) — sent to company owners when a new
  // terms/privacy version enters its 14-day notice window.
  { key: "legal.policy_update",              name: "Policy update notice",   description: "A new terms or privacy version takes effect within 14 days.", category: "security",   defaultChannels: ["in_app", "email"] },
  // Welcome (spec 078 T149, research R37) — one-time email when a brand-new
  // account is created on first sign-in. Email only: there is no in-app
  // notification for it, because the person receiving it has just signed in.
  { key: "account.welcome",                  name: "Welcome",                description: "One-time welcome email for a new account.",                  category: "system",     defaultChannels: ["email"] },
];

export const NOTIFICATION_TYPE_KEYS = NOTIFICATION_TYPES.map((t) => t.key);
export const NOTIFICATION_TYPE_BY_KEY: Record<string, NotificationTypeDef> = Object.fromEntries(
  NOTIFICATION_TYPES.map((t) => [t.key, t]),
);

export const UpdateWorkspaceNotificationRuleSchema = z.object({
  channels: z.array(z.enum(CHANNEL_KEYS)).optional(),
  isEnabled: z.boolean().optional(),
});
export type UpdateWorkspaceNotificationRuleInput = z.infer<typeof UpdateWorkspaceNotificationRuleSchema>;

// ─── Per-(type × channel) message templates ─────────────────
// Workspace admins author the actual subject/body/templateId users see.
// `variables` is freeform JSON so it can hold WhatsApp's ordered template
// params (array of {{var}} expressions) or any other provider-specific bag.

export const UpdateNotificationMessageTemplateSchema = z.object({
  subject: z.string().nullish(),
  body: z.string().nullish(),
  templateId: z.string().nullish(),
  variables: z.unknown().optional(),
  isEnabled: z.boolean().optional(),
});
export type UpdateNotificationMessageTemplateInput = z.infer<
  typeof UpdateNotificationMessageTemplateSchema
>;

export type NotificationMessageTemplateDTO = {
  id: string;
  workspaceId: string;
  typeKey: string;
  channelKey: ChannelKey;
  subject: string | null;
  body: string | null;
  templateId: string | null;
  variables: unknown;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
};

/** Hints the message editor renders per channel — what fields apply, and the
 *  short help text shown above the inputs. WhatsApp uses templateId+variables;
 *  the other channels use subject/body. */
export type ChannelMessageHint = {
  fields: Array<"subject" | "body" | "templateId" | "variables">;
  intro: string;
};

export const CHANNEL_MESSAGE_HINTS: Record<ChannelKey, ChannelMessageHint> = {
  email: {
    fields: ["subject", "body"],
    intro:
      "Subject + body. Use {{user.name}}, {{workspace.name}}, {{title}}, {{body}}, or any path under {{data.…}} to interpolate the event payload.",
  },
  in_app: {
    fields: ["subject", "body"],
    intro: "Title + body shown in the in-app dropdown. Mustache placeholders supported.",
  },
  slack: {
    fields: ["body"],
    intro: "Slack message text. Slack markdown (mrkdwn) is supported.",
  },
  whatsapp: {
    fields: ["templateId", "variables"],
    intro:
      "WhatsApp Business requires a pre-approved template. Enter the template name/id and the ordered list of {{1}}, {{2}}… parameter expressions (each can use {{user.name}}, {{title}}, {{data.foo}}, etc.).",
  },
  sms: {
    fields: ["body"],
    intro: "SMS body. Keep under 160 characters where possible.",
  },
  webhook: {
    fields: ["subject", "body"],
    intro: "Title + body fields are included alongside the event data in the POSTed JSON.",
  },
  push: {
    fields: ["subject", "body"],
    intro: "Push notification title + body shown on the device.",
  },
};
