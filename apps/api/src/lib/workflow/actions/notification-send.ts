import { z } from "zod";
import { dispatchNotification } from "../../../services/notification-dispatcher.service.js";
import { LongTemplateSchema, RecipientsSchema, SETTINGS_INVALID, TemplateTextSchema, readConfig } from "./config-schemas.js";
import { failed } from "./task-common.js";
import { priorEffect, recipientStep, recordEffectAfter } from "../step-effects.js";
import { aboutItem } from "../../../services/workflow/item-access.js";
import { leftOutReason, nobodyReason, recipientIds, toldOf } from "./recipients.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// notification.send (catalogue "Other actions"): through dispatchNotification with the type
// `workflow.message`, so the workspace's notification rules apply. Recipients are members who can open
// the item of the run; anyone else is left out and named in the details.
//
// Once per recipient per run step (spec 080, R8, fix round 26a): a WorkflowStepEffect row, keyed
// `<stepId>#<userId>`, is written after each dispatch. A resumed step skips the recipients already
// recorded, so a temporary error after recipient 3 does not notify 1 and 2 again. A crash between a
// dispatch and its row can still repeat that one notice: dispatchNotification writes through its own
// client, so it cannot share this step's transaction.

const Config = z.object({
  recipients: RecipientsSchema,
  title: TemplateTextSchema,
  body: LongTemplateSchema.optional(),
});

async function notify(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const named = recipientIds(ctx, config.recipients);
  const { told, skipped: leftOut } = await toldOf(ctx, named.ids);
  const skipped = [...named.skipped, ...leftOut];
  if (told.length === 0) return { status: "skipped", plainReason: nobodyReason(leftOut), details: { skipped } };
  if (dry) return { status: "succeeded", details: { dryRun: true, recipients: told, skipped } };

  // One effect per recipient (`<stepId>#<userId>`): a retry after a temporary error notifies only the
  // recipients not yet recorded.
  const notified: string[] = [];
  for (const userId of told) {
    const key = recipientStep(ctx.stepId, userId);
    if ((await priorEffect(ctx.prisma, ctx.source.runId, key)) !== null) continue;
    await dispatchNotification(ctx.prisma, {
      typeKey: "workflow.message",
      userId,
      workspaceId: ctx.workspaceId,
      about: aboutItem(ctx.event),
      title: config.title,
      ...(config.body === undefined ? {} : { body: config.body }),
      data: {
        workflowId: ctx.source.workflowId,
        runId: ctx.source.runId,
        taskId: ctx.context.task?.id ?? null,
      },
    });
    await recordEffectAfter(ctx.prisma, ctx.source.runId, key, { itemKind: "notification", itemId: ctx.source.runId });
    notified.push(userId);
  }
  if (notified.length === 0) {
    return { status: "succeeded", details: { notified, skipped, alreadyNotified: true } };
  }
  return { status: "succeeded", ...leftOutReason(leftOut), details: { notified, skipped } };
}

export const notificationSend: ActionModule = {
  type: "notification.send",
  // The catalogue's authority is "be a member", which the runner checks before any step.
  authority: async () => ({ allowed: true }),
  plan: (ctx) => notify(ctx, true),
  run: (ctx) => notify(ctx, false),
};
