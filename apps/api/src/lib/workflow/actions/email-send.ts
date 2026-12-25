import { z } from "zod";
import { queueEmailJob } from "../../../services/mail/queue.js";
import { workflowJobId } from "../job-ids.js";
import { priorEffect, recipientStep, recordEffectAfter } from "../step-effects.js";
import { LongTemplateSchema, RecipientsSchema, SETTINGS_INVALID, TemplateTextSchema, readConfig } from "./config-schemas.js";
import { demoSandboxBlocked } from "./demo-guard.js";
import { aboutItem } from "../../../services/workflow/item-access.js";
import { leftOutReason, nobodyReason, recipientIds, toldOf } from "./recipients.js";
import { failed } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// email.send (catalogue "Other actions"): members who can open the item of the run, by way of emailsQueue. One
// job per recipient, each with an idempotent job id: a resumed run cannot send twice (spec 080, R8).
// The subject is plain text: it becomes the email's heading, which the template renders through
// React, so it is not escaped here. The body reaches the template as text, also escaped by React
// (see the catalogue's `escape: "none"`). A body with a link whose address is javascript:, data: or
// vbscript: is refused before anything is queued.

const Config = z.object({
  recipients: RecipientsSchema,
  subject: TemplateTextSchema,
  body: LongTemplateSchema,
});

const FALLBACK_SUBJECT = "A message from a workflow";
const LINK_ATTRIBUTE = /\b(?:href|src)\s*=\s*("[^"]*"|'[^']*'|[^\s>]*)/gi;
const UNSAFE_SCHEME = /^(?:javascript|vbscript|data):/i;

/**
 * The character references a browser would decode inside an attribute: numeric ones (`&#106;`,
 * `&#x6A`, with or without the semicolon) and named ones (`&colon;`, `&Tab;`, `&NewLine;`, …). Names
 * the table does not know are left as they are. The match is case-insensitive, which only refuses
 * more: a reference that is not decoded here could still be decoded by a browser.
 */
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  colon: ":",
  tab: "\t",
  newline: "\n",
  lpar: "(",
  rpar: ")",
  sol: "/",
  bsol: "\\",
  period: ".",
  comma: ",",
  semi: ";",
  excl: "!",
  quot: '"',
  apos: "'",
  amp: "&",
  num: "#",
  equals: "=",
  percnt: "%",
  lowbar: "_",
  hyphen: "-",
  dash: "-",
  plus: "+",
  commat: "@",
};
const REFERENCE = /&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z][a-zA-Z0-9]*);)/g;

function codePointText(code: number, whole: string): string {
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

/** The attribute value with every character reference decoded, in one pass (a decoded `&` is not decoded again). */
function decodeReferences(value: string): string {
  return value.replace(REFERENCE, (whole, hex?: string, decimal?: string, name?: string) => {
    if (hex !== undefined) return codePointText(parseInt(hex, 16), whole);
    if (decimal !== undefined) return codePointText(parseInt(decimal, 10), whole);
    if (name === undefined) return whole;
    return NAMED_REFERENCES[name.toLowerCase()] ?? whole;
  });
}

/** True when an href or src in the HTML names a javascript:, data: or vbscript: address. */
export function hasUnsafeLink(html: string): boolean {
  for (const match of html.matchAll(LINK_ATTRIBUTE)) {
    const quoted = match[1] ?? "";
    const raw = quoted.replace(/^["']|["']$/g, "");
    // Browsers ignore whitespace and control characters inside a scheme, so they are removed after decoding.
    const scheme = decodeReferences(raw).replace(/[\u0000-\u0020\u007f]/g, "");
    if (UNSAFE_SCHEME.test(scheme)) return true;
  }
  return false;
}

/** The subject as plain text: no line breaks or control characters, trimmed. */
function plainSubject(subject: string): string {
  const cleaned = subject.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return cleaned === "" ? FALLBACK_SUBJECT : cleaned;
}

async function sendEmail(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  if (await demoSandboxBlocked(ctx.prisma, { workspaceId: ctx.workspaceId, ownerId: ctx.ownerId, actorId: ctx.context.actorId }, "email.send")) {
    return { status: "skipped", plainReason: "Email is not sent from a demo sandbox", details: { reason: "demo_sandbox_restricted" } };
  }

  const named = recipientIds(ctx, config.recipients);
  const { told, skipped: leftOut } = await toldOf(ctx, named.ids);
  const skipped = [...named.skipped, ...leftOut];
  if (told.length === 0) return { status: "skipped", plainReason: nobodyReason(leftOut), details: { skipped } };
  if (hasUnsafeLink(config.body)) {
    return failed("The email contains a link that is not allowed");
  }

  const title = plainSubject(config.subject);
  if (dry) {
    return { status: "succeeded", details: { dryRun: true, recipients: told, skipped } };
  }
  // At most once per recipient per run step (R8, fix round 26a): each recipient has an effect row keyed
  // `<stepId>#<userId>`, written after its job is queued. A retry queues only the recipients not yet recorded.
  const queued: string[] = [];
  const users = await ctx.prisma.user.findMany({ where: { id: { in: told } }, select: { id: true, email: true } });
  for (const user of users) {
    const key = recipientStep(ctx.stepId, user.id);
    if ((await priorEffect(ctx.prisma, ctx.source.runId, key)) !== null) continue;
    // One job per recipient: the run and step make the first part, the recipient the last.
    const jobId = workflowJobId("email", ctx.source.runId, ctx.stepId, user.id);
    const sent = await queueEmailJob(
      "send-email",
      { type: "workflow_email", to: user.email, userId: user.id, about: aboutItem(ctx.event), title, body: config.body },
      { jobId },
    );
    if (!sent) return failed("This installation sends no mail. The administrator can set it up.", { reason: "no_mail" });
    await recordEffectAfter(ctx.prisma, ctx.source.runId, key, { itemKind: "email", itemId: jobId });
    queued.push(user.id);
  }
  if (queued.length === 0) return { status: "succeeded", details: { alreadyQueued: true, skipped } };
  return { status: "succeeded", ...leftOutReason(leftOut), details: { queued, skipped } };
}

export const emailSend: ActionModule = {
  type: "email.send",
  // The catalogue's authority is "be a member", which the runner checks before any step.
  authority: async () => ({ allowed: true }),
  plan: (ctx) => sendEmail(ctx, true),
  run: (ctx) => sendEmail(ctx, false),
};
