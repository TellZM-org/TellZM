import { z } from "zod";
import { addressHash } from "../../address-hash.js";
import { checkOutboundUrl } from "../../safe-fetch.js";
import { webhooksQueue } from "../../queues.js";
import { hasCapability } from "../../../services/permission-resolver.service.js";
import { ADDRESS_WAITS, addressWaits } from "../../../services/workflow/address-change.service.js";
import { workflowJobId } from "../job-ids.js";
import { priorEffect, recordEffectAfter } from "../step-effects.js";
import { IdSchema, LongTemplateSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { demoSandboxBlocked } from "./demo-guard.js";
import { failed } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, StepOutcome } from "./registry.js";

// webhook.deliver (catalogue "Other actions"): an OUTBOUND endpoint of the rule's own workspace that
// is active and has not been switched off, through webhooksQueue. The job id names the run and the
// step, so a resumed run does not deliver twice (spec 080, R8). The payload is the JSON the runner
// rendered; it is queued as the parsed object, because the webhook worker sends it as the event's
// `data`.

const Config = z.object({
  endpointId: IdSchema,
  payload: LongTemplateSchema.optional(),
});

async function deliver(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  if (await demoSandboxBlocked(ctx.prisma, { workspaceId: ctx.workspaceId, ownerId: ctx.ownerId, actorId: ctx.context.actorId }, "webhook.deliver")) {
    return { status: "skipped", plainReason: "Webhooks are not sent from a demo sandbox", details: { reason: "demo_sandbox_restricted" } };
  }

  // Only an endpoint of this workspace: the worker signs the body with that endpoint's secret.
  const endpoint = await ctx.prisma.webhookEndpoint.findFirst({
    where: { id: config.endpointId, workspaceId: ctx.workspaceId },
    select: { id: true, url: true, isInbound: true, isActive: true, disabledAt: true },
  });
  if (endpoint === null) return failed("That webhook is not in this workspace");
  if (endpoint.isInbound) {
    return { status: "skipped", plainReason: "That webhook receives calls; it does not send them", details: { reason: "endpoint_is_inbound" } };
  }
  if (!endpoint.isActive) {
    return { status: "skipped", plainReason: "The endpoint is paused", details: { reason: "endpoint_paused" } };
  }
  if (endpoint.disabledAt !== null) {
    return { status: "skipped", plainReason: "That webhook was switched off after repeated failures", details: { reason: "endpoint_disabled" } };
  }

  if (!endpoint.url) {
    return failed("That webhook has no destination address");
  }
  const urlCheck = checkOutboundUrl(endpoint.url);
  if (!urlCheck.ok) {
    return failed(urlCheck.message);
  }

  if (await addressWaits(ctx.prisma, ctx.source.workflowId, endpoint.id)) {
    return { status: "skipped", plainReason: ADDRESS_WAITS, details: { reason: "address_waits", endpointId: endpoint.id } };
  }

  let payload: unknown;
  if (config.payload !== undefined) {
    try {
      payload = JSON.parse(config.payload);
    } catch {
      return failed("The payload is not valid JSON");
    }
  }

  if (dry) return { status: "succeeded", details: { dryRun: true, endpointId: endpoint.id } };
  // At most once per run step (R8): a step whose delivery was already queued (a resumed run) queues none.
  const prior = await priorEffect(ctx.prisma, ctx.source.runId, ctx.stepId);
  if (prior !== null) {
    return { status: "succeeded", details: { endpointId: endpoint.id, queued: true, alreadyQueued: true } };
  }
  const jobId = workflowJobId("webhook", ctx.source.runId, ctx.stepId);
  await webhooksQueue.add(
    "deliver-webhook",
    {
      endpointId: endpoint.id,
      workspaceId: ctx.workspaceId,
      addressHash: addressHash(endpoint.url),
      ...(payload === undefined ? {} : { payload }),
    },
    { jobId },
  );
  // The effect is the delivery job's id: the webhook worker sends it, so this is the delivery the step made.
  await recordEffectAfter(ctx.prisma, ctx.source.runId, ctx.stepId, { itemKind: "webhook", itemId: jobId });
  return { status: "succeeded", details: { endpointId: endpoint.id, queued: true } };
}

export const webhookDeliver: ActionModule = {
  type: "webhook.deliver",
  authority: async (owner): Promise<Authority> => {
    if (await hasCapability(owner.prisma, owner.ownerId, owner.workspaceId, "manage_integrations")) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: "The workflow's owner cannot send to webhooks",
      requirement: "manage_integrations",
      kind: "capability",
    };
  },
  plan: (ctx) => deliver(ctx, true),
  run: (ctx) => deliver(ctx, false),
};
