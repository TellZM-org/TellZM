import { prisma } from "@axon/db";
import type { Prisma } from "@prisma/client";
import { safeRequest } from "../lib/safe-fetch.js";
import { signBody } from "../lib/outbound-webhook-signer.js";
import { resolveWebhookSecret } from "../services/webhook-signature.service.js";
import { addressHash } from "../lib/address-hash.js";
import { createWorker } from "../lib/worker-factory.js";
import {
  checkCapabilityRunPause,
  notifyAutomationPausedOnce,
} from "../edition/entitlements.js";

// Spec 078 T218 — the delivery only stores the first slice of the response,
// so the body is capped at 64 KB; a bigger one is refused (TOO_LARGE).
const MAX_RESPONSE_BYTES = 64 * 1024;
const DELIVERY_TIMEOUT_MS = 30_000;
// Spec 078 T225 — the same auto-disable threshold deliverEvent applies.
const FAILURE_THRESHOLD = 50;

type WebhookJobData = {
  endpointId: string;
  event?: string;
  payload?: Record<string, unknown>;
  /** The workspace of the workflow rule that queued the job (set by the executor). */
  workspaceId?: string;
  /** The address the job was queued for (set by the executor). */
  addressHash?: string;
};

type WebhookJobHandle = { id?: string | null; attemptsMade?: number };

export type WebhookJobOutcome =
  | { delivered: true; statusCode: number }
  | { delivered: false; blocked: true; reason: string }
  | { skipped: true; reason: string };

type EndpointRow = {
  id: string;
  failureCount: number;
};

/**
 * Spec 078 T225 — delivery accounting, mirroring deliverEvent: write the
 * attempt to WebhookDelivery (no status: nothing was answered) and count the
 * failure toward auto-disable. Until now this worker counted nothing, so an
 * endpoint that could never succeed was retried forever without ever being
 * switched off.
 */
async function recordAttemptFailure(
  endpoint: EndpointRow,
  event: string,
  payload: Record<string, unknown>,
  message: string,
  attempt: number,
): Promise<void> {
  await prisma.webhookDelivery.create({
    data: {
      endpointId: endpoint.id,
      event,
      payload: payload as Prisma.InputJsonValue,
      statusCode: null,
      response: message,
      attempt,
      deliveredAt: null,
    },
  });
  const nextFailureCount = endpoint.failureCount + 1;
  await prisma.webhookEndpoint.update({
    where: { id: endpoint.id },
    data: {
      failureCount: nextFailureCount,
      disabledAt: nextFailureCount >= FAILURE_THRESHOLD ? new Date() : undefined,
    },
  });
}

/**
 * One delivery attempt (spec 078 T218 + T213). Extracted from the inline
 * Worker callback so tests can drive it directly.
 *
 * - The URL is judged by safeRequest at connect time: a private address makes
 *   NO request, is recorded (WebhookDelivery row with no status and the
 *   blocked message), and is a FINAL failure — the job resolves without
 *   throwing, so BullMQ schedules no retry.
 * - When the endpoint has a secret (secretEnc authoritative, plain `secret`
 *   as fallback — resolveWebhookSecret), the request carries
 *   `x-axon-signature`, computed exactly like deliverEvent's. No secret → no
 *   header, as before.
 */
export async function processWebhookJob(data: WebhookJobData, job: WebhookJobHandle): Promise<WebhookJobOutcome> {
  // Load the endpoint
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: data.endpointId },
  });

  if (!endpoint) {
    throw new Error(`Webhook endpoint ${data.endpointId} not found`);
  }

  // The workflow executor names the rule's workspace on the job. An endpoint
  // of any other workspace is never delivered to (and never signed for): the
  // job ends here, without a request, a delivery row or a retry. Jobs queued
  // before this check existed carry no workspace and are let through.
  if (data.workspaceId !== undefined && data.workspaceId !== endpoint.workspaceId) {
    return { skipped: true, reason: "Endpoint does not belong to the workflow's workspace" };
  }

  // An inbound endpoint is an address others call, never a delivery target.
  if (endpoint.isInbound) {
    return { skipped: true, reason: "Endpoint is inbound" };
  }

  if (!endpoint.url) {
    throw new Error(`Webhook endpoint ${data.endpointId} has no URL configured`);
  }

  if (!endpoint.isActive) {
    return { skipped: true, reason: "Endpoint is inactive" };
  }

  // Spec 078 T225 — an endpoint switched off after repeated failures is
  // never delivered to (deliverEvent refuses these too; the executor already
  // refuses at enqueue time, this catches jobs queued before the disable).
  if (endpoint.disabledAt) {
    return { skipped: true, reason: "Endpoint is disabled" };
  }

  // What a workflow sent to one address does not go to another one that was set meanwhile (spec 088).
  if (data.addressHash !== undefined && data.addressHash !== addressHash(endpoint.url)) {
    return { skipped: true, reason: "The address was changed after this was sent" };
  }

  // Spec 078 — the run-time pause for the workflow `webhook.deliver` path
  // (the same pause outbound-events' deliverEvent applies): on a plan
  // without the outboundWebhooks capability the delivery is dropped without
  // an HTTP call, without a delivery row and without a retry. The endpoint
  // keeps its definition and the company gets the once-per-period notice.
  // Report mode never pauses.
  const pause = await checkCapabilityRunPause(prisma, endpoint.workspaceId, "outboundWebhooks");
  if (pause.paused) {
    console.info(
      `[webhook-worker] delivery skipped: plan paused workspace=${endpoint.workspaceId} endpoint=${endpoint.id}`,
    );
    try {
      const ws = await prisma.workspace.findUnique({
        where: { id: endpoint.workspaceId },
        select: { companyId: true },
      });
      if (ws) await notifyAutomationPausedOnce(prisma, ws.companyId);
    } catch {
      // The skip itself must not fail on the notice.
    }
    return { skipped: true, reason: "Delivery skipped: the plan no longer includes outbound webhooks" };
  }

  const payload = data.payload ?? {};
  const event = data.event ?? "workflow.action";
  const body = JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    data: payload,
  });

  // T213 — resolve the signing secret. A secretEnc that fails to decrypt is a
  // hard failure (never fall back to the stale plain value, never send
  // unsigned). T225 — the failed attempt is RECORDED and counted before the
  // job throws: the old throw happened before any delivery row was written,
  // so the endpoint never counted a failure and was never switched off.
  const resolved = resolveWebhookSecret({ secret: endpoint.secret, secretEnc: endpoint.secretEnc });
  if (!resolved.ok) {
    const message = `Webhook endpoint ${endpoint.id}: cannot resolve signing secret: ${resolved.reason}`;
    try {
      await recordAttemptFailure(endpoint, event, payload, message, (job.attemptsMade ?? 0) + 1);
    } catch (rowErr) {
      console.error("[webhook-worker] failed to record the unresolved-secret attempt:", rowErr);
    }
    throw new Error(message);
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Axon-Event": event,
    "X-Axon-Delivery": job.id ?? "",
  };
  if (resolved.secret !== "") {
    headers["x-axon-signature"] = signBody(resolved.secret, body);
  }

  const response = await safeRequest(endpoint.url, {
    method: "POST",
    headers,
    body,
    maxBytes: MAX_RESPONSE_BYTES,
    timeoutMs: DELIVERY_TIMEOUT_MS,
  });

  if (!response.ok) {
    const attempt = (job.attemptsMade ?? 0) + 1;
    if (response.reason === "BLOCKED_HOST" || response.reason === "BAD_URL") {
      // No HTTP call happened. T225 — a blocked address was already recorded;
      // a malformed STORED url is now recorded the same way, and both count
      // as a failure toward auto-disable. Both are permanent
      // misconfigurations, not transient outages, so the job resolves without
      // throwing and BullMQ schedules no retry.
      try {
        await recordAttemptFailure(endpoint, event, payload, response.message, attempt);
      } catch (rowErr) {
        console.error("[webhook-worker] failed to record the refused attempt:", rowErr);
      }
      return { delivered: false, blocked: true, reason: response.message };
    }
    // Transient failures (timeout, DNS, connection) behave like the network
    // errors did before: no row, job throws, BullMQ applies its policy.
    throw new Error(`Webhook delivery failed: ${response.message}`);
  }

  const responseBody = response.bytes.toString("utf8");
  const statusCode = response.status;
  const success = statusCode >= 200 && statusCode < 300;

  // Create delivery record
  await prisma.webhookDelivery.create({
    data: {
      endpointId: endpoint.id,
      event,
      payload: payload as Prisma.InputJsonValue,
      statusCode,
      response: responseBody.slice(0, 10000), // cap response body size
      attempt: (job.attemptsMade ?? 0) + 1,
      deliveredAt: success ? new Date() : null,
    },
  });

  // Spec 078 T225 — the answer statuses feed the same auto-disable counter
  // deliverEvent uses (a 3xx now reaches here as a result, so a redirected
  // endpoint is finally counted), and a success resets it.
  if (success) {
    if (endpoint.failureCount > 0) {
      await prisma.webhookEndpoint.update({
        where: { id: endpoint.id },
        data: { failureCount: 0 },
      });
    }
    return { delivered: true, statusCode };
  }

  const nextFailureCount = endpoint.failureCount + 1;
  await prisma.webhookEndpoint.update({
    where: { id: endpoint.id },
    data: {
      failureCount: nextFailureCount,
      disabledAt: nextFailureCount >= FAILURE_THRESHOLD ? new Date() : undefined,
    },
  });

  throw new Error(`Webhook delivery failed with status ${statusCode}: ${responseBody.slice(0, 500)}`);
}

const worker = createWorker(
  "webhooks",
  async (job) => {
    return await processWebhookJob(job.data as WebhookJobData, job);
  },
  {
    concurrency: 5,
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 200 },
  },
);

worker.on("completed", (job) => {
  console.log(`[webhook-worker] Job ${job.id ?? "unknown"} completed`);
});

export { worker as webhookWorker };
