// Outbound webhook event subscriptions — service (spec 078 T165).
//
// The inline Prisma code of routes/webhook-subscriptions.route.ts moved here
// so the route carries no data access and creation can be gated on the
// outboundWebhooks plan capability. Behaviour is unchanged: same error codes,
// same response bodies, and DELETE still only ever removes an event
// SUBSCRIPTION row of the connection's own workspace.

import { hasCapability } from "./permission-resolver.service.js";
import type { PrismaClient } from "@prisma/client";
import { randomBytes } from "node:crypto";
import {
  validateTriggerFilterShape,
  type SubscribeWebhookInput,
  type SubscribedEndpointDTO,
  type TriggerFilterTree,
} from "@axon/shared-types";
import type { DetailedResult } from "../lib/service-result.js";
import { checkOutboundUrl } from "../lib/safe-fetch.js";
import { encryptString } from "../lib/crypto.js";
import { assertCapability } from "../edition/entitlements.js";

function generateSecret(): string {
  return `wbk_${randomBytes(32).toString("hex")}`;
}

/**
 * Create an outbound event subscription (a WebhookEndpoint row scoped to the
 * connection's workspace) for an assistant-issued subscription.
 *
 * Refuses with PLAN_CAPABILITY_REQUIRED (enforce mode) when the workspace's
 * plan lacks the outboundWebhooks capability; in report mode the creation
 * proceeds and one would-block audit entry is written.
 */
export async function createWebhookSubscription(
  prisma: PrismaClient,
  connWorkspaceId: string,
  createdById: string,
  data: SubscribeWebhookInput,
): Promise<DetailedResult<SubscribedEndpointDTO>> {
  // Validate filter-tree shape (depth + count) before storing.
  if (data.filters) {
    const check = validateTriggerFilterShape(data.filters as TriggerFilterTree);
    if (!check.ok) {
      return { error: "VALIDATION_ERROR", message: check.reason };
    }
  }

  // Spec 078 T218 — judge the URL at save time so the user learns about a
  // private address while typing it. A host NAME is accepted here; it is
  // judged at connect time by safeRequest.
  const urlCheck = checkOutboundUrl(data.url);
  if (!urlCheck.ok) {
    return { error: "VALIDATION_ERROR", message: urlCheck.message };
  }

  // Spec 078 T165 — creating a subscription is create-time: gate it on the
  // plan capability. Reading, using and deleting existing subscriptions are
  // never gated.
  const capGate = await assertCapability(prisma, { workspaceId: connWorkspaceId }, "outboundWebhooks");
  if (!capGate.ok) return capGate.error;

  // Spec 078 T213 — the webhook worker signs deliveries with the
  // secretEnc value (authoritative; plain `secret` is the fallback for
  // legacy rows). Write it on creation the same way
  // integration.service.createWebhookEndpoint does; the plain column keeps
  // its current role so existing readers keep working. Read per call.
  const encKey = process.env["ENCRYPTION_KEY"] || "";
  if (!encKey) {
    return { error: "CONFIG_ERROR", message: "ENCRYPTION_KEY not configured" };
  }

  const secret = generateSecret();
  const created = await prisma.webhookEndpoint.create({
    data: {
      workspaceId: connWorkspaceId,
      createdById,
      name: `n8n: ${data.eventType}`,
      secret,
      secretEnc: encryptString(secret, encKey),
      url: data.url,
      events: [data.eventType],
      isInbound: false,
      isActive: true,
      subscriptionEventType: data.eventType,
      subscriptionFilters: (data.filters as unknown) ?? undefined,
    },
    select: {
      id: true,
      url: true,
      subscriptionEventType: true,
      subscriptionFilters: true,
      createdAt: true,
    },
  });

  const dto: SubscribedEndpointDTO = {
    endpointId: created.id,
    secret,
    url: created.url ?? data.url,
    eventType: created.subscriptionEventType ?? data.eventType,
    filters: created.subscriptionFilters ?? null,
    createdAt: created.createdAt.toISOString(),
  };
  return { data: dto };
}

/**
 * Delete an event subscription by id. Only a subscription of the connection's
 * own workspace can be deleted — never an inbound endpoint or a workflow
 * endpoint — and a foreign or non-subscription id answers NOT_FOUND exactly
 * like a missing one. The person who made it deletes it, or somebody with
 * "Manage Integrations" (spec 088).
 */
export async function deleteWebhookSubscription(
  prisma: PrismaClient,
  connWorkspaceId: string,
  userId: string,
  endpointId: string,
): Promise<DetailedResult<{ deleted: true }>> {
  const ep = await prisma.webhookEndpoint.findFirst({
    where: {
      id: endpointId,
      workspaceId: connWorkspaceId,
      subscriptionEventType: { not: null },
    },
    select: { id: true, createdById: true },
  });
  if (!ep) {
    return { error: "NOT_FOUND", message: "Subscription not found" };
  }
  if (ep.createdById !== userId && !(await hasCapability(prisma, userId, connWorkspaceId, "manage_integrations"))) {
    return {
      error: "FORBIDDEN",
      message: 'Only the person who made this subscription, or somebody with "Manage Integrations", can delete it.',
    };
  }

  // deleteMany: a second, concurrent delete of the same id removes
  // nothing instead of failing.
  await prisma.webhookEndpoint.deleteMany({
    where: { id: ep.id, workspaceId: connWorkspaceId, subscriptionEventType: { not: null } },
  });
  return { data: { deleted: true } };
}
