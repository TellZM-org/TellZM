import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { signBody } from "../../lib/outbound-webhook-signer.js";
import { safeRequest } from "../../lib/safe-fetch.js";
import { resolveWebhookSecret } from "../webhook-signature.service.js";
import { isDemoWorkspace } from "../../edition/demo.js";
import { checkCapabilityRunPause, notifyAutomationPausedOnce } from "../../edition/entitlements.js";
import { whoCanReadEvent } from "./event-access.js";

// Spec 078 T218 — a delivery only stores the first slice of the response, so
// the body is capped at 64 KB; a bigger one is refused (TOO_LARGE).
const FAILURE_THRESHOLD = 50;
const MAX_RESPONSE_BYTES = 64 * 1024;
const DELIVERY_TIMEOUT_MS = 10_000;
const RESPONSE_SLICE = 4000; // cap to keep rows small

export type DeliveryPayload = {
  event: string;
  workspaceId: string;
  emittedAt: string;
  attemptNumber: number;
  data: unknown;
};

export type DeliveryResult =
  | { ok: true; status: number }
  | { ok: false; status: number | null; error: string };

/**
 * Deliver one event to one subscriber's webhook URL. Signs the body with
 * HMAC-SHA256 using the endpoint's secret, persists a WebhookDelivery row,
 * and manages the endpoint's failureCount / disabledAt lifecycle.
 *
 * Thrown errors propagate to BullMQ's retry policy. Caller is the worker
 * (T069), which uses 5 attempts with exponential backoff.
 */
export async function deliverEvent(
  prisma: PrismaClient,
  endpointId: string,
  payload: DeliveryPayload,
): Promise<DeliveryResult> {
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: endpointId },
    select: {
      id: true,
      url: true,
      secret: true,
      secretEnc: true,
      workspaceId: true,
      createdById: true,
      isActive: true,
      disabledAt: true,
      failureCount: true,
    },
  });
  if (!endpoint || !endpoint.url || !endpoint.isActive || endpoint.disabledAt) {
    return { ok: false, status: null, error: "Endpoint missing or disabled" };
  }

  // Asked for each attempt: the creator may have lost the project since the event, or since the last attempt (spec 086).
  // Nothing is sent and nothing is counted as a failure of the address.
  const { createdById } = endpoint;
  const readers = await whoCanReadEvent(prisma, endpoint.workspaceId, createdById === null ? [] : [createdById], payload.event, payload.data);
  if (createdById === null || !readers.has(createdById)) {
    return { ok: false, status: null, error: "The person who made this subscription cannot open what the event is about" };
  }

  // Spec 078 T067 — defense in depth behind the event-bus skip: a delivery
  // job for a demo sandbox workspace that somehow reached the worker (queued
  // before the restriction shipped, or a job enqueued through any other path)
  // is dropped here without an HTTP call and without a WebhookDelivery row.
  // Returning ok:false (not throwing) keeps BullMQ from retrying it.
  if (await isDemoWorkspace(prisma, endpoint.workspaceId)) {
    // eslint-disable-next-line no-console
    console.info(
      `[outbound-events] delivery skipped: demo sandbox workspace=${endpoint.workspaceId} endpoint=${endpoint.id}`,
    );
    return { ok: false, status: null, error: "Demo sandbox delivery skipped" };
  }

  // Spec 078 T167 — the run-time pause for the outbound-events path (the
  // worker's only run step is this delivery): on a plan without the
  // outboundWebhooks capability the delivery is dropped without an HTTP call
  // and without a WebhookDelivery row — same mechanics as the demo skip, so
  // BullMQ does not burn retries. The endpoint keeps its definition and
  // reactivates itself the moment the plan includes the capability.
  const pause = await checkCapabilityRunPause(prisma, endpoint.workspaceId, "outboundWebhooks");
  if (pause.paused) {
    // eslint-disable-next-line no-console
    console.info(
      `[outbound-events] delivery skipped: plan paused workspace=${endpoint.workspaceId} endpoint=${endpoint.id}`,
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
    return { ok: false, status: null, error: "Delivery skipped: the plan no longer includes outbound webhooks" };
  }

  // The signing secret: secretEnc is authoritative when set, the plain column
  // is the fallback for rows not yet backfilled (resolveWebhookSecret — the
  // same rule the workflow webhook worker and inbound verification use). A
  // secretEnc that cannot be decrypted is a failure of this attempt: never
  // sign with the stale plain value.
  //
  // Spec 078 T225 — the failed attempt is RECORDED (WebhookDelivery row, no
  // status) and counted toward auto-disable BEFORE the job throws. The old
  // throw happened before any row was written, so an endpoint whose secret
  // could not be decrypted never counted a failure and was never switched
  // off. Throwing is kept — BullMQ still applies the job's retry policy.
  const resolved = resolveWebhookSecret({ secret: endpoint.secret, secretEnc: endpoint.secretEnc });
  if (!resolved.ok) {
    const message = `Webhook endpoint ${endpoint.id}: cannot resolve signing secret: ${resolved.reason}`;
    await prisma.webhookDelivery.create({
      data: {
        endpointId: endpoint.id,
        event: payload.event,
        payload: payload as object,
        statusCode: null,
        response: message,
        attempt: payload.attemptNumber,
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
    throw new Error(message);
  }
  const body = JSON.stringify(payload);
  const signature = signBody(resolved.secret, body);
  const deliveryId = randomUUID();

  let status: number | null = null;
  let responseText = "";
  let networkError: string | null = null;
  let blockedAddress = false;

  // Spec 078 T218 — the URL is judged at connect time (literals directly):
  // a private address makes NO request at all and is recorded below like a
  // network failure, but it is NOT thrown — a blocked address is a permanent
  // misconfiguration, so returning ok:false keeps BullMQ from burning the
  // job's remaining attempts on it.
  const res = await safeRequest(endpoint.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-axon-signature": signature,
      "x-axon-event": payload.event,
      "x-axon-workspace": payload.workspaceId,
      "x-axon-delivery": deliveryId,
      "x-axon-attempt": String(payload.attemptNumber),
    },
    body,
    maxBytes: MAX_RESPONSE_BYTES,
    timeoutMs: DELIVERY_TIMEOUT_MS,
  });
  if (res.ok) {
    status = res.status;
    responseText = res.bytes.toString("utf8");
  } else {
    networkError = res.message;
    blockedAddress = res.reason === "BLOCKED_HOST";
  }

  const success = status !== null && status >= 200 && status < 300;

  // Persist the attempt to the existing WebhookDelivery log.
  await prisma.webhookDelivery.create({
    data: {
      endpointId: endpoint.id,
      event: payload.event,
      payload: payload as object,
      statusCode: status,
      response: networkError ?? responseText.slice(0, RESPONSE_SLICE),
      attempt: payload.attemptNumber,
      deliveredAt: success ? new Date() : null,
    },
  });

  // Update the endpoint's failure counter / auto-disable flag.
  if (success) {
    if (endpoint.failureCount > 0) {
      await prisma.webhookEndpoint.update({
        where: { id: endpoint.id },
        data: { failureCount: 0 },
      });
    }
    return { ok: true, status: status! };
  }

  const nextFailureCount = endpoint.failureCount + 1;
  const shouldDisable = nextFailureCount >= FAILURE_THRESHOLD;
  await prisma.webhookEndpoint.update({
    where: { id: endpoint.id },
    data: {
      failureCount: nextFailureCount,
      disabledAt: shouldDisable ? new Date() : undefined,
    },
  });

  if (blockedAddress) {
    return { ok: false, status: null, error: networkError ?? "Blocked address" };
  }

  // Throwing here makes BullMQ retry per the job's backoff policy. The
  // caller (worker) re-invokes deliverEvent with attemptNumber += 1.
  throw new Error(
    networkError
      ? `Network error: ${networkError}`
      : `Non-2xx status: ${status} ${responseText.slice(0, 200)}`,
  );
}
