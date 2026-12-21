// BullMQ worker for the outbound-events queue. One job = one delivery
// attempt to one subscriber's webhook URL. The job payload carries the
// endpoint id + the full payload (event + workspaceId + data + attempt).
//
// Retry policy is configured on the *job* (set when enqueued by
// `event-bus.emitEvent`): 5 attempts with exponential backoff
// (2s, 8s, 32s, 2m, 8m). BullMQ calls this worker for each attempt; we
// just need to call deliverEvent and re-throw on failure so BullMQ
// schedules the next retry.

import { prisma } from "@axon/db";
import {
  deliverEvent,
  type DeliveryPayload,
} from "../services/outbound-events/outbound-events.service.js";
import { createWorker } from "../lib/worker-factory.js";

type Job = {
  endpointId: string;
  payload: DeliveryPayload;
};

const worker = createWorker<Job>(
  "outbound-events",
  async (job) => {
    const { endpointId, payload } = job.data;
    // Update attemptNumber to match the BullMQ attempt counter (1-indexed).
    const attempt = (job.attemptsMade ?? 0) + 1;
    const payloadWithAttempt: DeliveryPayload = { ...payload, attemptNumber: attempt };
    // deliverEvent throws on non-2xx; BullMQ converts that into a retry.
    return await deliverEvent(prisma, endpointId, payloadWithAttempt);
  },
  {
    concurrency: 10, // 10 concurrent deliveries — small enough to be polite, big enough to keep up
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
);

// Retry-visibility warning moved to the worker factory's failure report (T101).

worker.on("ready", () => {
  // eslint-disable-next-line no-console
  console.log("[outbound-events] worker ready");
});

export {};
