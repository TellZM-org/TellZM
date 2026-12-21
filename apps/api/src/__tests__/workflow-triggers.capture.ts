/**
 * The capture queue for the trigger suite (spec 080, T030).
 *
 * `workflow-triggers.e2e.test.ts` mocks `lib/queues.js` so that `workflowRulesQueue`
 * is this object: the publisher's `addBulk` lands here instead of in Redis, and the
 * suite runs each captured job through the real runner.
 *
 * This module imports nothing at run time (the job type is type-only), so the mock
 * factory can load it without a module cycle through the queue it replaces.
 */
import type { WorkflowJobData } from "../services/workflow/events.js";

export type CapturedJob = {
  name: string;
  data: WorkflowJobData;
  opts: { jobId: string };
};

const jobs: CapturedJob[] = [];

/** Stands in for the `workflow-rules` queue. Only the methods the publisher and rules use exist. */
export const captureQueue = {
  async addBulk(batch: CapturedJob[]): Promise<CapturedJob[]> {
    jobs.push(...batch);
    return batch;
  },
  async add(name: string, data: WorkflowJobData, opts: { jobId: string }): Promise<CapturedJob> {
    const job: CapturedJob = { name, data, opts };
    jobs.push(job);
    return job;
  },
};

// The publisher's promises. The test file wraps `publishWorkflowEvents` so that every call
// registers its promise here as it starts. Awaiting these is how a case knows a background
// publish has finished, with no timing guess.
const inFlight: Array<Promise<unknown>> = [];

/** Registers a publish's promise and returns it unchanged. */
export function trackPublish<T>(publish: Promise<T>): Promise<T> {
  inFlight.push(publish);
  return publish;
}

/** Takes the publish promises registered since the last call. */
export function takeInFlight(): Array<Promise<unknown>> {
  return inFlight.splice(0, inFlight.length);
}

/** Takes every waiting job, in the order they were enqueued. */
export function drainCaptured(): CapturedJob[] {
  return jobs.splice(0, jobs.length);
}
