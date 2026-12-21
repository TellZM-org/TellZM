/**
 * The inbound webhook path (spec 080, T060, R9). Runs against the test database.
 *
 * A signed request goes through the real route; its queued processor job is captured, then run
 * through `processWebhookDelivery` with a recording queue, so the published `webhook.received`
 * event can be checked without Redis.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { buildFixture, seedRule, type Fixture, type SeededRule } from "../../__tests__/workflow-triggers.harness.js";
import { WEBHOOK_BODY_LIMIT_BYTES } from "../../services/workflow/webhook-event.js";
import { isRunJob, type RunBulkJob, type WorkflowQueue } from "../../services/workflow/events.js";
import { processWebhookDelivery, type WebhookProcessorJobData, type WebhookRetryQueue } from "../webhook-processor.worker.js";
import { workflowJobId } from "../../lib/workflow/job-ids.js";
import webhooksRoute from "../../routes/webhooks.route.js";

// The route's queue is captured: the job it would send to Redis lands here.
const enqueued = vi.hoisted(() => [] as Array<{ name: string; data: unknown; opts?: unknown }>);
vi.mock("../../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/queues.js")>();
  return {
    ...actual,
    webhookProcessorQueue: {
      add: async (name: string, data: unknown, opts?: unknown) => {
        enqueued.push({ name, data, opts });
        return { id: `captured-${enqueued.length}` };
      },
    },
  };
});

type Job = RunBulkJob;

function recordingQueue(): { queue: WorkflowQueue; jobs: Job[] } {
  const jobs: Job[] = [];
  return {
    jobs,
    queue: {
      addBulk: async (batch) => {
        jobs.push(...batch.filter(isRunJob));
        return batch;
      },
    },
  };
}

const jobsFor = (jobs: Job[], ruleId: string): Job[] => jobs.filter((job) => job.data.ruleId === ruleId);

type RetryCall = {
  name: string;
  data: WebhookProcessorJobData;
  opts: { jobId: string; attempts: number; backoff: { type: "exponential"; delay: number } };
};

/** A retry queue that records what it was asked to queue. */
function recordingRetry(): { retryQueue: WebhookRetryQueue; calls: RetryCall[] } {
  const calls: RetryCall[] = [];
  return {
    calls,
    retryQueue: {
      add: async (name, data, opts) => {
        calls.push({ name, data, opts });
        return { id: `retry-${calls.length}` };
      },
    },
  };
}

let fx: Fixture;
let endpointId: string;
let rule: SeededRule;

beforeEach(async () => {
  enqueued.length = 0;
  fx = await buildFixture();
  const endpoint = await prisma.webhookEndpoint.create({
    data: {
      workspaceId: fx.workspaceId,
      name: "Orders",
      secret: "webhook-processor-secret-0123456789",
      events: ["inbound"],
      isInbound: true,
      isActive: true,
      requireSignature: true,
    },
  });
  endpointId = endpoint.id;
  rule = await seedRule(fx, { projectId: null, trigger: { type: "webhook.received", config: { endpointId } } });
});

async function deliveryFor(payload: unknown): Promise<string> {
  const delivery = await prisma.webhookDelivery.create({
    data: {
      endpointId,
      event: "inbound",
      payload: payload as Prisma.InputJsonValue,
      statusCode: 200,
      attempt: 1,
      deliveredAt: new Date(),
    },
  });
  return delivery.id;
}

describe("webhook.received (T060)", () => {
  it("a delivery publishes one event with the body, the kept headers and the delivery id", async () => {
    const payload = { order: 7, items: ["a", "b"] };
    const deliveryId = await deliveryFor(payload);
    const { queue, jobs } = recordingQueue();

    const result = await processWebhookDelivery(
      prisma,
      {
        deliveryId,
        endpointId,
        payload,
        headers: { "x-custom-header": "kept", "content-type": "application/json" },
      },
      { queue },
    );

    expect(result.processed).toBe(true);
    const mine = jobsFor(jobs, rule.ruleId);
    expect(mine).toHaveLength(1);
    const event = mine[0]?.data.event;
    expect(event?.type).toBe("webhook.received");
    expect(event?.item).toEqual({ kind: "webhook", id: endpointId });
    expect(event?.data["body"]).toEqual(payload);
    expect(event?.data["bodyTooLarge"]).toBe(false);
    expect(event?.data["deliveryId"]).toBe(deliveryId);
    expect(event?.data["headers"]).toEqual({ "x-custom-header": "kept", "content-type": "application/json" });
  });

  it("a disabled endpoint publishes nothing", async () => {
    const deliveryId = await deliveryFor({ order: 1 });
    await prisma.webhookEndpoint.update({ where: { id: endpointId }, data: { isActive: false } });
    const { queue, jobs } = recordingQueue();

    const result = await processWebhookDelivery(prisma, { deliveryId, endpointId, payload: { order: 1 } }, { queue });

    expect(result.processed).toBe(false);
    expect(jobs).toHaveLength(0);
  });

  it("a failed publish does not throw: a publish-only retry is queued, and the retry publishes once", async () => {
    const payload = { order: 9 };
    const deliveryId = await deliveryFor(payload);
    const failing: WorkflowQueue = {
      addBulk: async () => {
        throw new Error("redis is down");
      },
    };
    const retries = recordingRetry();

    const first = await processWebhookDelivery(
      prisma,
      { deliveryId, endpointId, payload },
      { queue: failing, retryQueue: retries.retryQueue },
    );
    expect(first.processed).toBe(true);
    expect(retries.calls).toHaveLength(1);
    const retry = retries.calls[0];
    if (retry === undefined) throw new Error("no retry was queued");
    expect(retry.name).toBe("publish");
    expect(retry.data).toMatchObject({ deliveryId, endpointId, payload, publishOnly: true });
    expect(retry.opts).toEqual({
      jobId: workflowJobId("webhook", "publish", deliveryId),
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
    });

    const { queue, jobs } = recordingQueue();
    const retried = await processWebhookDelivery(prisma, retry.data, { queue });
    expect(retried.processed).toBe(true);
    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(1);
  });

  it("a publish-only retry throws when the publish still fails, so BullMQ runs it again", async () => {
    const payload = { order: 10 };
    const deliveryId = await deliveryFor(payload);
    const failing: WorkflowQueue = {
      addBulk: async () => {
        throw new Error("redis is down");
      },
    };

    await expect(
      processWebhookDelivery(prisma, { deliveryId, endpointId, payload, publishOnly: true }, { queue: failing }),
    ).rejects.toThrow(/workflow publish failed/);
  });

  it("a failed publish whose retry cannot be queued throws, so the whole job runs again", async () => {
    const payload = { order: 11 };
    const deliveryId = await deliveryFor(payload);
    const failing: WorkflowQueue = {
      addBulk: async () => {
        throw new Error("redis is down");
      },
    };
    const brokenRetry: WebhookRetryQueue = {
      add: async () => {
        throw new Error("retry queue is down");
      },
    };

    await expect(
      processWebhookDelivery(prisma, { deliveryId, endpointId, payload }, { queue: failing, retryQueue: brokenRetry }),
    ).rejects.toThrow(/retry queue is down/);
  });

  it("a body over 256 KiB is left out and flagged, and the rule still runs", async () => {
    const payload = { text: "x".repeat(WEBHOOK_BODY_LIMIT_BYTES + 1) };
    const deliveryId = await deliveryFor({ small: true });
    const { queue, jobs } = recordingQueue();

    await processWebhookDelivery(prisma, { deliveryId, endpointId, payload }, { queue });

    const mine = jobsFor(jobs, rule.ruleId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.data.event.data["bodyTooLarge"]).toBe(true);
    expect(mine[0]?.data.event.data).not.toHaveProperty("body");
    expect(mine[0]?.data.event.data["deliveryId"]).toBe(deliveryId);
  });

  it("a signed request through the route queues a job that publishes the event", async () => {
    const app: FastifyInstance = Fastify();
    app.decorate("prisma", prisma);
    await app.register(webhooksRoute);
    await app.ready();
    try {
      const body = JSON.stringify({ order: 42 });
      const endpoint = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } });
      const signature = `sha256=${createHmac("sha256", endpoint.secret).update(body).digest("hex")}`;

      const res = await app.inject({
        method: "POST",
        url: `/webhooks/inbound/${endpointId}`,
        headers: {
          "content-type": "application/json",
          "x-axon-signature": signature,
          "x-custom-header": "kept",
          authorization: "Bearer must-not-leak",
        },
        payload: body,
      });
      expect(res.statusCode).toBe(200);
      const deliveryId = (res.json() as { data: { deliveryId: string } }).data.deliveryId;

      expect(enqueued).toHaveLength(1);
      // A failed publish is retried by BullMQ: three attempts, backing off from 5 s.
      expect(enqueued[0]?.opts).toEqual({ attempts: 3, backoff: { type: "exponential", delay: 5000 } });
      const jobData = enqueued[0]?.data as WebhookProcessorJobData;
      expect(jobData.headers?.["x-custom-header"]).toBe("kept");
      expect(jobData.headers).not.toHaveProperty("authorization");
      expect(jobData.headers).not.toHaveProperty("x-axon-signature");

      const { queue, jobs } = recordingQueue();
      await processWebhookDelivery(prisma, jobData, { queue });

      const mine = jobsFor(jobs, rule.ruleId);
      expect(mine).toHaveLength(1);
      expect(mine[0]?.data.event.data["body"]).toEqual({ order: 42 });
      expect(mine[0]?.data.event.data["deliveryId"]).toBe(deliveryId);
    } finally {
      await app.close();
    }
  });

  it("the processor no longer enqueues the old execute-rule job", () => {
    const source = readFileSync(new URL("../webhook-processor.worker.ts", import.meta.url), "utf8");
    expect(source).not.toContain("execute-rule");
  });
});
