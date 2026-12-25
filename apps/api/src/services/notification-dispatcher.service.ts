/**
 * Centralized notification dispatcher.
 *
 * Every "tell user X about event Y" flow in the app should route through
 * `dispatchNotification`. The dispatcher resolves the workspace's rule for
 * the type (or falls back to the type's defaults), filters by which channels
 * the super admin has enabled system-wide, and fans out to each enabled
 * channel's sender.
 *
 * Channel senders today:
 *   - in_app  → write a Notification row (existing dropdown UI)
 *   - email   → enqueue on emailsQueue (existing worker)
 *   - slack / whatsapp / sms / webhook / push → stub; logs "unimplemented"
 *
 * Adding a new channel = drop a sender into CHANNEL_SENDERS below; flip
 * isEnabled in CommunicationChannel; admin UI picks it up automatically.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import {
  CHANNEL_KEYS,
  NOTIFICATION_TYPE_BY_KEY,
  type ChannelKey,
} from "@axon/shared-types";
import { queueEmailJob } from "./mail/queue.js";
import { storedAbout, whoMayBeTold, type NotificationAbout } from "./notification-about.js";
import { isMailAvailable } from "./mail/transport.js";
import { getRealtimeSocketService } from "../lib/realtime-slot.js";
import { shouldSendEmail } from "./email/suppression.service.js";
import { isDemoUser, isDemoWorkspace } from "../edition/demo.js";

/** Display names used when a channel row is created on first toggle (no seed migration). */
const CHANNEL_NAMES: Record<ChannelKey, string> = {
  email: "Email",
  in_app: "In-app",
  slack: "Slack",
  whatsapp: "WhatsApp",
  sms: "SMS",
  webhook: "Webhook",
  push: "Push",
};

/** Fresh installations have no CommunicationChannel rows; only these default on. */
function defaultChannelEnabled(key: ChannelKey): boolean {
  return key === "in_app" || key === "email";
}

function channelIsEnabled(
  key: ChannelKey,
  row: { isEnabled: boolean } | undefined,
): boolean {
  if (row) return row.isEnabled;
  return defaultChannelEnabled(key);
}

// ─── Mustache-style variable substitution ──────────────────
// Supports {{var}} and {{a.b.c}} dotted paths; missing values render as "".
function renderTemplate(tpl: string, vars: Record<string, unknown>): string {
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, expr: string) => {
    const path = expr.split(".");
    let cur: unknown = vars;
    for (const p of path) {
      if (cur === null || cur === undefined) return "";
      cur = (cur as Record<string, unknown>)[p];
    }
    if (cur === null || cur === undefined) return "";
    if (typeof cur === "object") return JSON.stringify(cur);
    return String(cur);
  });
}

/**
 * Build the variable bag a message template can resolve against. The dispatcher
 * makes recipient + workspace data available to admins authoring messages so
 * they can write things like "Hi {{user.name}}, {{title}} is ready in {{workspace.name}}".
 */
async function buildTemplateVars(
  prisma: PrismaClient,
  args: DispatchArgs,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {
    title: args.title,
    body: args.body ?? "",
    typeKey: args.typeKey,
    data: args.data ?? {},
  };
  if (args.userId) {
    const u = await prisma.user.findUnique({
      where: { id: args.userId },
      select: { id: true, name: true, email: true, phone: true },
    });
    if (u) out["user"] = u;
  }
  if (args.workspaceId) {
    const w = await prisma.workspace.findUnique({
      where: { id: args.workspaceId },
      select: { id: true, name: true, slug: true },
    });
    if (w) out["workspace"] = w;
  }
  return out;
}

type ResolvedMessage = {
  /** Final subject (post-substitution) — used by email and as in-app title. */
  title: string;
  /** Final body text (post-substitution). */
  body: string | undefined;
  /** Provider-specific template id (WhatsApp, push). */
  templateId?: string;
  /** Provider-specific variable list (e.g. WhatsApp ordered template params). */
  variables?: unknown;
};

/** Render a template row's {subject, body, variables} with the given vars. */
function applyTemplateRow(
  tpl: {
    subject: string | null;
    body: string | null;
    templateId: string | null;
    variables: unknown;
  },
  fallbackTitle: string,
  fallbackBody: string | undefined,
  vars: Record<string, unknown>,
): ResolvedMessage {
  const subject = tpl.subject ? renderTemplate(tpl.subject, vars) : fallbackTitle;
  const body = tpl.body ? renderTemplate(tpl.body, vars) : fallbackBody;
  // Variables for WhatsApp template — admin authors per-position {{var}}
  // expressions; we resolve each before sending.
  let variables: unknown = tpl.variables;
  if (Array.isArray(variables)) {
    variables = (variables as unknown[]).map((v) =>
      typeof v === "string" ? renderTemplate(v, vars) : v,
    );
  } else if (variables && typeof variables === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(variables as Record<string, unknown>)) {
      out[k] = typeof v === "string" ? renderTemplate(v, vars) : v;
    }
    variables = out;
  }
  return {
    title: subject,
    body,
    ...(tpl.templateId ? { templateId: tpl.templateId } : {}),
    ...(variables !== undefined && variables !== null ? { variables } : {}),
  };
}

/** Resolution chain for the wording of a single channel's message:
 *    1. Workspace-scoped template (per-(ws, type, channel)) — if isEnabled
 *    2. System-wide template     (per-(type, channel))      — if isEnabled
 *    3. Caller-provided title/body
 *  Each level overrides the previous; an empty subject/body at one level falls
 *  through to the next, so workspace admins can override just the subject and
 *  inherit the body from system. */
async function resolveMessageForChannel(
  prisma: PrismaClient,
  args: DispatchArgs,
  channel: ChannelKey,
  vars: Record<string, unknown>,
): Promise<ResolvedMessage> {
  // Start with the system row so workspace overrides cascade on top.
  const systemTpl = await prisma.systemNotificationMessageTemplate.findUnique({
    where: { typeKey_channelKey: { typeKey: args.typeKey, channelKey: channel } },
  });
  let resolved: ResolvedMessage = { title: args.title, body: args.body };
  if (systemTpl && systemTpl.isEnabled) {
    resolved = applyTemplateRow(systemTpl, args.title, args.body, vars);
  }

  if (args.workspaceId) {
    const wsTpl = await prisma.notificationMessageTemplate.findUnique({
      where: {
        workspaceId_typeKey_channelKey: {
          workspaceId: args.workspaceId,
          typeKey: args.typeKey,
          channelKey: channel,
        },
      },
    });
    if (wsTpl && wsTpl.isEnabled) {
      // Workspace overrides cascade onto whatever we have so far — empty
      // subject/body at the workspace level falls through to system or args.
      resolved = applyTemplateRow(wsTpl, resolved.title, resolved.body, vars);
    }
  }

  return resolved;
}

// ─── Dispatch ────────────────────────────────────────────────

export type DispatchArgs = {
  /** Stable type key from NOTIFICATION_TYPES catalogue. */
  typeKey: string;
  /** Recipient. Required for in_app + email; channels that don't need a user
   *  (e.g. workspace-wide webhook) ignore this. */
  userId: string;
  /** Workspace context for rule lookup. Pass `null` for system-level events. */
  workspaceId: string | null;
  /** What it is about: a person who cannot open that is told nothing, on no channel (spec 086). */
  about: NotificationAbout;
  title: string;
  body?: string;
  /** Free-form payload — written to Notification.data, included in webhook
   *  body, included in email template variables. */
  data?: Record<string, unknown>;
  /** Optional override for email recipient (defaults to user.email). */
  emailTo?: string;
  /** Optional template extras for email. */
  emailTemplate?: { type: string; [k: string]: unknown };
};

export type DispatchResult = {
  channelsAttempted: ChannelKey[];
  channelsSent: ChannelKey[];
  channelsSkipped: { channel: ChannelKey; reason: string }[];
  channelsFailed: { channel: ChannelKey; error: string }[];
};

export async function dispatchNotification(
  prisma: PrismaClient,
  args: DispatchArgs,
): Promise<DispatchResult> {
  const result: DispatchResult = {
    channelsAttempted: [],
    channelsSent: [],
    channelsSkipped: [],
    channelsFailed: [],
  };

  const typeDef = NOTIFICATION_TYPE_BY_KEY[args.typeKey];
  if (!typeDef) {
    result.channelsSkipped.push({ channel: "in_app", reason: `Unknown notification type '${args.typeKey}'` });
    return result;
  }

  if (!(await whoMayBeTold(prisma, [args.userId], args.about)).has(args.userId)) {
    result.channelsSkipped.push({ channel: "in_app", reason: "The person cannot open what this is about" });
    return result;
  }

  // 1. Determine target channels. Resolution chain:
  //      workspace rule → system rule → code-level default.
  //    Each level can mute the type entirely (`isEnabled = false`).
  let channels: ChannelKey[] = typeDef.defaultChannels;
  const systemRule = await prisma.systemNotificationRule.findUnique({
    where: { notificationTypeKey: args.typeKey },
  });
  if (systemRule) {
    if (!systemRule.isEnabled) {
      // System has muted this type. A workspace rule with isEnabled=true
      // below will still un-mute it (workspace wins for explicit toggles).
    } else if (systemRule.channels.length > 0) {
      channels = systemRule.channels.filter((c): c is ChannelKey =>
        (CHANNEL_KEYS as readonly string[]).includes(c),
      );
    }
  }
  if (args.workspaceId) {
    const rule = await prisma.workspaceNotificationRule.findUnique({
      where: {
        workspaceId_notificationTypeKey: {
          workspaceId: args.workspaceId,
          notificationTypeKey: args.typeKey,
        },
      },
    });
    if (rule) {
      if (!rule.isEnabled) {
        // Workspace explicitly muted this type — wins over system enable.
        return result;
      }
      if (rule.channels.length > 0) {
        channels = rule.channels.filter((c): c is ChannelKey =>
          (CHANNEL_KEYS as readonly string[]).includes(c),
        );
      }
    } else if (systemRule && !systemRule.isEnabled) {
      // No workspace override and system muted it → don't fire.
      return result;
    }
  } else if (systemRule && !systemRule.isEnabled) {
    // System-wide event with system mute and no workspace context → drop.
    return result;
  }

  // 2. Filter by system-level isEnabled.
  const channelRows = await prisma.communicationChannel.findMany({
    where: { key: { in: channels } },
  });
  const channelByKey = new Map(channelRows.map((c) => [c.key, c]));

  // Build the variable bag once — every channel resolves against the same context.
  const vars = await buildTemplateVars(prisma, args);

  // 3. Fan out.
  for (const ch of channels) {
    result.channelsAttempted.push(ch);
    const row = channelByKey.get(ch);
    if (!channelIsEnabled(ch, row)) {
      result.channelsSkipped.push({ channel: ch, reason: "Channel disabled by super admin" });
      continue;
    }
    // Spec 078 T067 — a demo user, and anything running on behalf of a demo
    // sandbox workspace, cannot cause an EMAIL to be sent to anyone. Two
    // checks because recipient and acting context can differ: the workspace
    // gates sandbox-originated dispatches, the recipient gates system-level
    // events (workspaceId null) that name a demo user. In-app and the stub
    // channels are unaffected — sandbox notifications stay inside the
    // sandbox. Email-sending paths that bypass this dispatcher carry their
    // own guards (action-executor, member-profile, form-process
    // notifications); the route-level invitation paths are deny-listed in
    // cloud/demo/demo-restrictions.plugin.ts.
    if (ch === "email") {
      if (!isMailAvailable()) {
        result.channelsSkipped.push({ channel: ch, reason: "This installation sends no mail" });
        continue;
      }
      if (args.workspaceId && (await isDemoWorkspace(prisma, args.workspaceId))) {
        result.channelsSkipped.push({ channel: ch, reason: "Demo sandbox workspace" });
        // eslint-disable-next-line no-console
        console.info(
          `[notify] email skipped: demo sandbox workspace=${args.workspaceId} type=${args.typeKey} user=${args.userId}`,
        );
        continue;
      }
      if (await isDemoUser(prisma, args.userId)) {
        result.channelsSkipped.push({ channel: ch, reason: "Recipient is a demo user" });
        // eslint-disable-next-line no-console
        console.info(
          `[notify] email skipped: recipient is a demo user type=${args.typeKey} user=${args.userId}`,
        );
        continue;
      }
      // Spec 078 phase 9 (T154, R39) — opt-out by category and the address
      // suppression list. The in-app channel is unaffected: an opted-out
      // user still gets the notification in the app, just no email. The
      // worker re-checks at send time (a job queued before the opt-out is
      // still stopped), so this gate only needs the queue-time decision.
      const emailCategory = typeDef.category;
      const recipientEmail =
        args.emailTo ??
        (
          await prisma.user.findUnique({
            where: { id: args.userId },
            select: { email: true },
          })
        )?.email ??
        null;
      const decision = await shouldSendEmail(prisma, {
        userId: args.userId,
        email: recipientEmail,
        category: emailCategory,
        type: args.typeKey,
      });
      if (!decision.send) {
        result.channelsSkipped.push({ channel: ch, reason: `Email not sent: ${decision.reason}` });
        // eslint-disable-next-line no-console
        console.info(
          `[notify] email skipped (${decision.reason}): type=${args.typeKey} user=${args.userId}`,
        );
        continue;
      }
    }
    const sender = CHANNEL_SENDERS[ch];
    if (!sender) {
      result.channelsSkipped.push({ channel: ch, reason: "No sender implemented" });
      continue;
    }
    try {
      const resolved = await resolveMessageForChannel(prisma, args, ch, vars);
      await sender(prisma, args, (row?.config as Record<string, unknown>) ?? {}, resolved);
      result.channelsSent.push(ch);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      result.channelsFailed.push({ channel: ch, error: msg });
      // Don't throw — one failed channel mustn't block the others.
      console.error(`[notify] ${ch} send failed for type=${args.typeKey} user=${args.userId}:`, msg);
    }
  }

  return result;
}

// ─── Channel senders ────────────────────────────────────────

type ChannelSender = (
  prisma: PrismaClient,
  args: DispatchArgs,
  channelConfig: Record<string, unknown>,
  resolved: ResolvedMessage,
) => Promise<void>;

const CHANNEL_SENDERS: Partial<Record<ChannelKey, ChannelSender>> = {
  in_app: async (prisma, args, _cfg, resolved) => {
    const row = await prisma.notification.create({
      data: {
        userId: args.userId,
        type: args.typeKey,
        title: resolved.title,
        body: resolved.body ?? null,
        ...(await storedAbout(prisma, args.about, (args.data ?? {}) as Prisma.InputJsonObject)),
      },
    });
    // Spec 080 (T040): the recipient's open tabs learn of the row now, not on their next poll.
    // The payload is the notification as the API returns it (socket-events.ts, notification:new).
    getRealtimeSocketService()?.emitToUser(args.userId, "notification:new", {
      notification: {
        id: row.id,
        userId: row.userId,
        type: row.type,
        title: row.title,
        body: row.body,
        data: row.data,
        isRead: row.isRead,
        readAt: row.readAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      },
    });
  },

  email: async (prisma, args, _cfg, resolved) => {
    let to = args.emailTo;
    if (!to) {
      const user = await prisma.user.findUnique({
        where: { id: args.userId },
        select: { email: true },
      });
      to = user?.email;
    }
    if (!to) {
      throw new Error("No recipient email address available");
    }
    const template = args.emailTemplate ?? {
      type: args.typeKey,
      title: resolved.title,
      body: resolved.body,
      data: args.data,
    };
    await queueEmailJob(
      "send-email",
      // `userId` rides along so the worker's send-time suppression gate can
      // re-check opt-out for jobs that were queued before the user opted out
      // (spec 078 phase 9). `about` for the same reason: access can be gone by then (spec 086).
      { userId: args.userId, to, about: args.about, ...template },
      {
        removeOnComplete: 100,
        removeOnFail: 100,
        attempts: 3,
        backoff: { type: "exponential", delay: 5_000 },
      },
    );
  },

  // Stubs — the channel exists in the registry and admins can pick it, but
  // the actual transport isn't wired yet. Each one is one focused PR away.
  slack: async (_p, args, _cfg, resolved) => {
    console.log(`[notify:slack] (unimplemented) type=${args.typeKey} user=${args.userId} title="${resolved.title}" body="${resolved.body ?? ""}"`);
  },
  whatsapp: async (_p, args, _cfg, resolved) => {
    console.log(
      `[notify:whatsapp] (unimplemented) type=${args.typeKey} user=${args.userId} templateId=${resolved.templateId ?? "(none)"} variables=${JSON.stringify(resolved.variables ?? null)} title="${resolved.title}"`,
    );
  },
  sms: async (_p, args, _cfg, resolved) => {
    console.log(`[notify:sms] (unimplemented) type=${args.typeKey} user=${args.userId} body="${resolved.body ?? resolved.title}"`);
  },
  webhook: async (_p, args, _cfg, resolved) => {
    console.log(
      `[notify:webhook] (unimplemented) type=${args.typeKey} user=${args.userId} payload=${JSON.stringify({ title: resolved.title, body: resolved.body, templateId: resolved.templateId, variables: resolved.variables, data: args.data })}`,
    );
  },
  push: async (_p, args, _cfg, resolved) => {
    console.log(`[notify:push] (unimplemented) type=${args.typeKey} user=${args.userId} title="${resolved.title}"`);
  },
};

// ─── CRUD: channels (super-admin) ───────────────────────────

export async function listChannels(prisma: PrismaClient) {
  const rows = await prisma.communicationChannel.findMany({ orderBy: { key: "asc" } });
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return CHANNEL_KEYS.map((key) => {
    const row = byKey.get(key);
    if (row) return row;
    return {
      id: `default:${key}`,
      key,
      name: CHANNEL_NAMES[key],
      description: null,
      isEnabled: defaultChannelEnabled(key),
      config: {},
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
  });
}

export async function updateChannel(
  prisma: PrismaClient,
  channelKey: string,
  patch: { isEnabled?: boolean; config?: Record<string, unknown> },
) {
  if (!(CHANNEL_KEYS as readonly string[]).includes(channelKey)) {
    throw new Error(`Unknown channel key '${channelKey}'`);
  }
  const key = channelKey as ChannelKey;
  const create: Prisma.CommunicationChannelCreateInput = {
    key,
    name: CHANNEL_NAMES[key],
    isEnabled: patch.isEnabled ?? defaultChannelEnabled(key),
    config: (patch.config ?? {}) as Prisma.InputJsonValue,
  };
  const update: Prisma.CommunicationChannelUpdateInput = {};
  if (patch.isEnabled !== undefined) update.isEnabled = patch.isEnabled;
  if (patch.config !== undefined) update.config = patch.config as Prisma.InputJsonValue;

  return prisma.communicationChannel.upsert({
    where: { key: channelKey },
    create,
    update,
  });
}

// ─── CRUD: workspace rules ──────────────────────────────────

export async function listWorkspaceRules(prisma: PrismaClient, workspaceId: string) {
  return prisma.workspaceNotificationRule.findMany({
    where: { workspaceId },
    orderBy: { notificationTypeKey: "asc" },
  });
}

export async function upsertWorkspaceRule(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    notificationTypeKey: string;
    channels?: ChannelKey[];
    isEnabled?: boolean;
  },
) {
  const data: Record<string, unknown> = {
    workspaceId: args.workspaceId,
    notificationTypeKey: args.notificationTypeKey,
  };
  if (args.channels !== undefined) data["channels"] = args.channels;
  if (args.isEnabled !== undefined) data["isEnabled"] = args.isEnabled;

  return prisma.workspaceNotificationRule.upsert({
    where: {
      workspaceId_notificationTypeKey: {
        workspaceId: args.workspaceId,
        notificationTypeKey: args.notificationTypeKey,
      },
    },
    create: data as Prisma.WorkspaceNotificationRuleCreateInput,
    update: {
      ...(args.channels !== undefined ? { channels: args.channels } : {}),
      ...(args.isEnabled !== undefined ? { isEnabled: args.isEnabled } : {}),
    },
  });
}

// ─── CRUD: message templates ────────────────────────────────
// One row per (workspace, type, channel). Admins author the actual subject /
// body / WhatsApp templateId+variables that the dispatcher renders against
// the recipient + workspace context.

export async function listMessageTemplates(
  prisma: PrismaClient,
  workspaceId: string,
  typeKey?: string,
) {
  return prisma.notificationMessageTemplate.findMany({
    where: { workspaceId, ...(typeKey ? { typeKey } : {}) },
    orderBy: [{ typeKey: "asc" }, { channelKey: "asc" }],
  });
}

export async function getMessageTemplate(
  prisma: PrismaClient,
  workspaceId: string,
  typeKey: string,
  channelKey: string,
) {
  return prisma.notificationMessageTemplate.findUnique({
    where: {
      workspaceId_typeKey_channelKey: { workspaceId, typeKey, channelKey },
    },
  });
}

export async function upsertMessageTemplate(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    typeKey: string;
    channelKey: string;
    subject?: string | null;
    body?: string | null;
    templateId?: string | null;
    variables?: unknown;
    isEnabled?: boolean;
  },
) {
  const create: Prisma.NotificationMessageTemplateUncheckedCreateInput = {
    workspaceId: args.workspaceId,
    typeKey: args.typeKey,
    channelKey: args.channelKey,
    subject: args.subject ?? null,
    body: args.body ?? null,
    templateId: args.templateId ?? null,
    variables: (args.variables ?? null) as Prisma.InputJsonValue,
    isEnabled: args.isEnabled ?? true,
  };
  const update: Prisma.NotificationMessageTemplateUncheckedUpdateInput = {};
  if (args.subject !== undefined) update.subject = args.subject;
  if (args.body !== undefined) update.body = args.body;
  if (args.templateId !== undefined) update.templateId = args.templateId;
  if (args.variables !== undefined) update.variables = args.variables as Prisma.InputJsonValue;
  if (args.isEnabled !== undefined) update.isEnabled = args.isEnabled;

  return prisma.notificationMessageTemplate.upsert({
    where: {
      workspaceId_typeKey_channelKey: {
        workspaceId: args.workspaceId,
        typeKey: args.typeKey,
        channelKey: args.channelKey,
      },
    },
    create,
    update,
  });
}

/** "Reset to system default" — drop the workspace's override row so the
 *  dispatcher falls through to the system template (or caller args). */
export async function deleteMessageTemplate(
  prisma: PrismaClient,
  workspaceId: string,
  typeKey: string,
  channelKey: string,
) {
  return prisma.notificationMessageTemplate.deleteMany({
    where: { workspaceId, typeKey, channelKey },
  });
}

/** "Reset rule to system default" — drop the workspace's per-type rule row so
 *  channel routing + isEnabled fall through to the system rule (or code default). */
export async function deleteWorkspaceRule(
  prisma: PrismaClient,
  workspaceId: string,
  notificationTypeKey: string,
) {
  return prisma.workspaceNotificationRule.deleteMany({
    where: { workspaceId, notificationTypeKey },
  });
}

// ─── CRUD: system rules + templates (super-admin) ────────────
// Org-wide defaults that every workspace inherits unless it overrides them.

export async function listSystemRules(prisma: PrismaClient) {
  return prisma.systemNotificationRule.findMany({
    orderBy: { notificationTypeKey: "asc" },
  });
}

export async function upsertSystemRule(
  prisma: PrismaClient,
  args: {
    notificationTypeKey: string;
    channels?: ChannelKey[];
    isEnabled?: boolean;
  },
) {
  const create: Prisma.SystemNotificationRuleUncheckedCreateInput = {
    notificationTypeKey: args.notificationTypeKey,
    channels: args.channels ?? [],
    isEnabled: args.isEnabled ?? true,
  };
  const update: Prisma.SystemNotificationRuleUncheckedUpdateInput = {};
  if (args.channels !== undefined) update.channels = args.channels;
  if (args.isEnabled !== undefined) update.isEnabled = args.isEnabled;

  return prisma.systemNotificationRule.upsert({
    where: { notificationTypeKey: args.notificationTypeKey },
    create,
    update,
  });
}

export async function deleteSystemRule(prisma: PrismaClient, notificationTypeKey: string) {
  return prisma.systemNotificationRule.deleteMany({ where: { notificationTypeKey } });
}

export async function listSystemMessageTemplates(prisma: PrismaClient, typeKey?: string) {
  return prisma.systemNotificationMessageTemplate.findMany({
    where: typeKey ? { typeKey } : {},
    orderBy: [{ typeKey: "asc" }, { channelKey: "asc" }],
  });
}

export async function getSystemMessageTemplate(
  prisma: PrismaClient,
  typeKey: string,
  channelKey: string,
) {
  return prisma.systemNotificationMessageTemplate.findUnique({
    where: { typeKey_channelKey: { typeKey, channelKey } },
  });
}

export async function upsertSystemMessageTemplate(
  prisma: PrismaClient,
  args: {
    typeKey: string;
    channelKey: string;
    subject?: string | null;
    body?: string | null;
    templateId?: string | null;
    variables?: unknown;
    isEnabled?: boolean;
  },
) {
  const create: Prisma.SystemNotificationMessageTemplateUncheckedCreateInput = {
    typeKey: args.typeKey,
    channelKey: args.channelKey,
    subject: args.subject ?? null,
    body: args.body ?? null,
    templateId: args.templateId ?? null,
    variables: (args.variables ?? null) as Prisma.InputJsonValue,
    isEnabled: args.isEnabled ?? true,
  };
  const update: Prisma.SystemNotificationMessageTemplateUncheckedUpdateInput = {};
  if (args.subject !== undefined) update.subject = args.subject;
  if (args.body !== undefined) update.body = args.body;
  if (args.templateId !== undefined) update.templateId = args.templateId;
  if (args.variables !== undefined) update.variables = args.variables as Prisma.InputJsonValue;
  if (args.isEnabled !== undefined) update.isEnabled = args.isEnabled;

  return prisma.systemNotificationMessageTemplate.upsert({
    where: { typeKey_channelKey: { typeKey: args.typeKey, channelKey: args.channelKey } },
    create,
    update,
  });
}

export async function deleteSystemMessageTemplate(
  prisma: PrismaClient,
  typeKey: string,
  channelKey: string,
) {
  return prisma.systemNotificationMessageTemplate.deleteMany({
    where: { typeKey, channelKey },
  });
}
