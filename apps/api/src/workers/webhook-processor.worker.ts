import { prisma } from "@axon/db";
import type { PrismaClient } from "@prisma/client";
import { getAdapter } from "../integrations/base/adapter.js";
import { MappingError, applyMapping } from "../lib/integration/field-mapper.js";
import { webhookProcessorQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { workflowJobId } from "../lib/workflow/job-ids.js";
import { publishWorkflowEvents, type PublishDeps } from "../services/workflow/events.js";
import { integrationAccess } from "../services/integration.service.js";
import { webhookReceivedEvent } from "../services/workflow/webhook-event.js";

// Ensure adapters are registered
import "../integrations/generic-rest/adapter.js";
import "../integrations/github/adapter.js";
import "../integrations/slack/adapter.js";

export type WebhookProcessorJobData = {
  deliveryId: string;
  endpointId: string;
  payload: unknown;
  /** The request headers the route kept (credentials and signatures already removed). */
  headers?: Record<string, string>;
  /**
   * Set on the retry job a failed publish queues: it only publishes (no mappings, so they run once),
   * and it throws when the publish fails, so BullMQ runs it again.
   */
  publishOnly?: true;
};

export type WebhookProcessorResult = {
  processed: boolean;
  /** Runs the publisher enqueued for the delivery's `webhook.received` event. */
  published: number;
  mappedRecords: number;
};

/** The job name of a publish-only retry (the processor's other job is "process"). */
export const PUBLISH_RETRY_JOB_NAME = "publish";

/** The part of the processor's queue a retry is queued on. The real queue satisfies it; tests pass a fake. */
export type WebhookRetryQueue = {
  add(
    name: string,
    data: WebhookProcessorJobData,
    opts: { jobId: string; attempts: number; backoff: { type: "exponential"; delay: number } },
  ): Promise<unknown>;
};

export type WebhookProcessorDeps = PublishDeps & {
  /** Where a publish-only retry is queued. Defaults to the real `webhook-processor` queue. */
  retryQueue?: WebhookRetryQueue;
};

/**
 * Processes one stored delivery: publishes `webhook.received` to the workflow engine, then runs
 * the integration mappings. A disabled endpoint publishes nothing and maps nothing.
 *
 * A failed publish does not block the mappings and is not repeated by them: a publish-only retry
 * is queued (deterministic id, three attempts, exponential backoff) before the mappings run, so the
 * mappings run once per delivery. If queueing the retry itself fails, this job throws, and BullMQ runs
 * it again before the mappings have run.
 */
export async function processWebhookDelivery(
  prisma: PrismaClient,
  data: WebhookProcessorJobData,
  deps: WebhookProcessorDeps = {},
): Promise<WebhookProcessorResult> {
  const delivery = await prisma.webhookDelivery.findUnique({
    where: { id: data.deliveryId },
    include: { endpoint: true },
  });

  if (!delivery) {
    throw new Error(`Webhook delivery ${data.deliveryId} not found`);
  }

  const endpoint = delivery.endpoint;
  const workspaceId = endpoint.workspaceId;

  if (!endpoint.isActive) {
    return { processed: false, published: 0, mappedRecords: 0 };
  }

  // 1. The workflow engine: one event, fanned out by the publisher to every rule of the endpoint.
  const event = webhookReceivedEvent({
    deliveryId: delivery.id,
    workspaceId,
    endpointId: endpoint.id,
    body: data.payload,
    headers: data.headers ?? {},
  });
  const published = await publishWorkflowEvents(prisma, [event], undefined, deps);

  if (data.publishOnly === true) {
    // The retry job: publish only. A failed publish throws, so BullMQ runs this retry again.
    if (published.error === true) {
      throw new Error(`workflow publish failed for webhook delivery ${delivery.id}`);
    }
    return { processed: true, published: published.enqueued, mappedRecords: 0 };
  }

  // A failed publish is retried by its own job. The retry is queued before the mappings run, so an
  // error queueing it stops this attempt before any mapping has written (and BullMQ runs it again).
  if (published.error === true) {
    const retry: WebhookProcessorJobData = { ...data, headers: data.headers ?? {}, publishOnly: true };
    const retryQueue: WebhookRetryQueue = deps.retryQueue ?? webhookProcessorQueue;
    await retryQueue.add(PUBLISH_RETRY_JOB_NAME, retry, {
      jobId: workflowJobId("webhook", "publish", delivery.id),
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
    });
  }

  // 2. Find integration mappings for inbound webhooks in this workspace
  const integrations = await prisma.integration.findMany({
    where: {
      workspaceId,
      isActive: true,
    },
    include: {
      mappings: {
        where: {
          isActive: true,
          direction: { in: ["INBOUND", "BIDIRECTIONAL"] },
        },
      },
    },
  });

  let mappedCount = 0;

  for (const integration of integrations) {
    const adapter = getAdapter(integration.provider);
    if (!adapter?.parseWebhookEvent) continue;

    const normalized = adapter.parseWebhookEvent(data.payload);
    if (!normalized) continue;
    // The records are written by the integration's creator, with their access (spec 086).
    const by = { userId: integration.createdById, access: await integrationAccess(prisma, integration) };

    for (const mapping of integration.mappings) {
      try {
        const externalRecord = {
          id: normalized.externalId,
          entity: mapping.sourceEntity,
          fields: normalized.fields,
          rawPayload: data.payload,
        };

        const mappingConfig = {
          filterConditions: mapping.filterConditions as Array<{
            field: string;
            operator: string;
            value: unknown;
          }> | null,
          transformRules: mapping.transformRules as Array<{
            field: string;
            transform: "uppercase" | "lowercase" | "trim";
          }> | null,
          fieldMap: mapping.fieldMap as Record<string, string>,
        };

        const result = await applyMapping(externalRecord, mappingConfig, prisma, workspaceId, by);

        if (result) mappedCount++;
      } catch (err) {
        // A refused record stands in the integration's log with its reason, as in a sync.
        if (err instanceof MappingError) {
          await prisma.integrationSyncLog.create({
            data: {
              integrationId: integration.id,
              mappingId: mapping.id,
              direction: "INBOUND",
              status: "error",
              recordsIn: 1,
              errors: [{ record: normalized.externalId, mappingId: mapping.id, targetEntity: mapping.targetEntity, error: err.reason }],
              completedAt: new Date(),
            },
          });
          continue;
        }
        console.error(
          `[webhook-processor] Mapping error for integration ${integration.id}:`,
          err instanceof Error ? err.message : "Unknown error",
        );
      }
    }
  }

  return {
    processed: true,
    published: published.enqueued,
    mappedRecords: mappedCount,
  };
}

const worker = createWorker(
  "webhook-processor",
  async (job) => processWebhookDelivery(prisma, job.data as WebhookProcessorJobData),
  {
    concurrency: 5,
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 200 },
  },
);

worker.on("completed", (job) => {
  console.log(`[webhook-processor] Job ${job.id ?? "unknown"} completed`);
});

export { worker as webhookProcessorWorker };
