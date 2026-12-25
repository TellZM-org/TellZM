import { createHash } from "node:crypto";
import { Worker } from "bullmq";
import { Worker as OldWorker } from "bullmq-v5";
import { afterEach, expect, it } from "vitest";
import { workflowJobId } from "../../../lib/workflow/job-ids.js";
import {
  closeAll,
  connectionOptions,
  deferred,
  newQueue,
  oldQueue,
  type Closable,
  type Payload,
  waitFor,
} from "./helpers.js";

const PREFIX = `axon-waiting-test-${process.pid}`;
const JOBS_PER_QUEUE = 40;
// Fixed, so that the ids of a run are the same on every run.
const SLOT = 1767225600000;
const RETRY = { attempts: 3, backoff: { type: "exponential" as const, delay: 1000 } };
const KEEP_100 = { removeOnComplete: 100, removeOnFail: 100 };

type JobOptions = {
  jobId?: string;
  delay?: number;
  attempts?: number;
  backoff?: { type: "exponential"; delay: number };
  removeOnComplete?: boolean | number | { count: number };
  removeOnFail?: boolean | number | { count: number };
};

/**
 * The queues of the program, each with the job name, the options and the job id pattern the program's `add` calls use.
 * A queue without `jobId` gets the ids BullMQ chooses: the program adds its repeating jobs that way, under ids that
 * depend on the scheduler, so a fixed id would not show the program's behaviour.
 */
type QueueSpec = { queue: string; name: string; base: JobOptions; jobId?: (index: number) => string };

const SPECS: QueueSpec[] = [
  {
    queue: "workflow-rules",
    name: "run-workflow-rule",
    base: { attempts: 3, backoff: { type: "exponential", delay: 5000 } },
    jobId: (i) => workflowJobId("rule", `rule-${i}`, `event-${i}`),
  },
  { queue: "emails", name: "send-email", base: {}, jobId: (i) => workflowJobId("email", "run-1", "step-1", `user-${i}`) },
  { queue: "webhooks", name: "deliver-webhook", base: {}, jobId: (i) => workflowJobId("webhook", "run-2", `step-${i}`) },
  { queue: "recurring-tasks", name: "generate-task", base: { removeOnComplete: true }, jobId: (i) => `recurring-rule-${i}` },
  {
    queue: "integration-sync",
    name: "integration-sync",
    base: { removeOnComplete: { count: 200 }, removeOnFail: { count: 100 } },
    jobId: (i) => `auto-sync:integration-${i}:${SLOT}`,
  },
  { queue: "integration-schedule", name: "integration-schedule-tick", base: KEEP_100 },
  {
    queue: "webhook-processor",
    name: "process",
    base: { attempts: 3, backoff: { type: "exponential", delay: 5000 } },
    jobId: (i) => workflowJobId("webhook", "publish", `delivery-${i}`),
  },
  { queue: "mcp-retention", name: "mcp-retention-daily", base: KEEP_100 },
  {
    queue: "google-sheets-sync",
    name: "sync",
    base: { removeOnComplete: 20, removeOnFail: 20, attempts: 3, backoff: { type: "exponential", delay: 5000 } },
    jobId: (i) => `immediate:mapping-${i}:${SLOT}`,
  },
  { queue: "process-metrics", name: "process-metrics-daily", base: KEEP_100 },
  { queue: "soft-delete-purge", name: "soft-delete-purge-daily", base: KEEP_100 },
  { queue: "page-schedule", name: "check-schedules", base: {} },
  { queue: "wiki-staleness", name: "check-staleness", base: {} },
  { queue: "page-export", name: "export", base: {}, jobId: (i) => `page-export-${i}` },
  { queue: "process-sla", name: "check-sla", base: { removeOnComplete: 10, removeOnFail: 10 } },
  { queue: "draft-revision-prune", name: "draft-revision-prune-daily", base: KEEP_100 },
  {
    queue: "outbound-events",
    name: "deliver",
    base: { attempts: 5, backoff: { type: "exponential", delay: 2000 }, removeOnComplete: { count: 100 }, removeOnFail: { count: 500 } },
  },
  { queue: "heartbeat", name: "heartbeat-tick", base: KEEP_100 },
  { queue: "data-export", name: "data-export", base: KEEP_100, jobId: (i) => `export-job-${i}` },
  { queue: "invite-expiry", name: "invite-expiry-daily", base: KEEP_100 },
  { queue: "auth-cleanup", name: "auth-cleanup-daily", base: KEEP_100 },
  { queue: "workflow-schedule", name: "workflow-schedule-tick", base: {} },
  {
    queue: "billing-events",
    name: "process-billing-event",
    base: { attempts: 5, backoff: { type: "exponential", delay: 1000 }, ...KEEP_100 },
    jobId: (i) => `billing-event-${i}`,
  },
  {
    queue: "billing-seat-sync",
    name: "seat-sync",
    base: { attempts: 8, backoff: { type: "exponential", delay: 5000 }, ...KEEP_100 },
    jobId: (i) => `seat-sync-company-${i}`,
  },
  { queue: "billing-maintenance", name: "billing-maintenance-daily", base: {} },
  { queue: "demo-sandbox-prune", name: "demo-sandbox-prune-tick", base: {} },
  { queue: "diagnostics-fail", name: "diagnostics-fail", base: {} },
  {
    queue: "workspace-duplication",
    name: "duplicate",
    base: {},
    jobId: (i) => createHash("sha256").update(`actor-${i}:key`).digest("hex"),
  },
];

type Kind = "retry" | "hold" | "delayed" | "waiting";

type Planned = {
  queue: string;
  name: string;
  jobId: string | undefined;
  opts: JobOptions;
  data: Payload;
  kind: Kind;
  key: string;
  expectedData: string;
};

/**
 * Per queue: 3 retrying jobs (the old worker fails each once), 1 held job (the old worker is still running it when it
 * closes), 10 delayed jobs of 1 to 3 seconds, and the rest waiting.
 */
function planJob(spec: QueueSpec, index: number): Planned {
  const kind: Kind = index < 3 ? "retry" : index === 3 ? "hold" : index < 14 ? "delayed" : "waiting";
  const delay = kind === "delayed" ? 1000 + (index % 3) * 1000 : 0;
  const jobId = spec.jobId?.(index);
  const data: Payload = {
    queue: spec.queue,
    index,
    kind,
    failOnce: kind === "retry",
    hold: kind === "hold",
  };
  const opts: JobOptions = {
    ...spec.base,
    ...(kind === "retry" ? RETRY : {}),
    ...(jobId === undefined ? {} : { jobId }),
    ...(delay > 0 ? { delay } : {}),
  };
  return {
    queue: spec.queue,
    name: spec.name,
    jobId,
    opts,
    data,
    kind,
    key: `${spec.queue}#${index}`,
    expectedData: JSON.stringify(data),
  };
}

const ALL: Planned[] = SPECS.flatMap((spec) =>
  Array.from({ length: JOBS_PER_QUEUE }, (_, index) => planJob(spec, index)),
);

type Run = {
  queue: string;
  by: "old" | "new";
  key: string;
  kind: string;
  startedAt: number;
  dueAt: number;
  attemptsMade: number;
  data: string;
};

type Seen = { data: Payload; attemptsMade: number; timestamp: number; opts: { delay?: number } };

function recordRun(runs: Run[], queue: string, by: "old" | "new", job: Seen, startedAt: number): void {
  runs.push({
    queue,
    by,
    key: `${queue}#${String(job.data["index"])}`,
    kind: String(job.data["kind"]),
    startedAt,
    dueAt: job.timestamp + (job.opts.delay ?? 0),
    attemptsMade: job.attemptsMade,
    data: JSON.stringify(job.data),
  });
}

function totalOf(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

const opened: Closable[] = [];

afterEach(async () => {
  await closeAll(opened);
});

/** The old release: adds the jobs, runs them until the held job is running, then closes while it still runs. */
async function oldPhase(spec: QueueSpec, runs: Run[], failedByOld: string[]): Promise<void> {
  const jobs = ALL.filter((job) => job.queue === spec.queue);
  const queue = oldQueue(spec.queue, PREFIX, opened);
  await queue.addBulk(jobs.map((job) => ({ name: job.name, data: job.data, opts: job.opts })));

  const gate = deferred();
  let holding = false;
  const worker = new OldWorker<Payload>(
    spec.queue,
    async (job) => {
      const startedAt = Date.now();
      if (job.data["hold"] === true) {
        holding = true;
        await gate.promise;
      }
      if (job.data["failOnce"] === true && job.attemptsMade === 0) {
        failedByOld.push(`${spec.queue}#${String(job.data["index"])}`);
        throw new Error("the old worker fails this job once");
      }
      recordRun(runs, spec.queue, "old", job, startedAt);
    },
    { connection: connectionOptions(), prefix: PREFIX, concurrency: 1 },
  );
  opened.push(worker);

  await waitFor(() => holding, 20_000, `${spec.queue}: the old worker takes its held job`);
  // Close is requested while the held job runs. Close waits for that job, as the program's shutdown does.
  const closing = worker.close();
  gate.resolve();
  await closing;
}

it(
  "each job of 28 queues is done once, none early, tries kept, data unchanged, and a stored id is not added again",
  async () => {
    const runs: Run[] = [];
    const failedByOld: string[] = [];

    await Promise.all(SPECS.map((spec) => oldPhase(spec, runs, failedByOld)));

    expect(failedByOld.length, "retrying jobs the old worker failed once").toBe(3 * SPECS.length);

    // Between the two releases: a job id that is still stored must not add a second job.
    for (const spec of SPECS) {
      const waiting = ALL.find((job) => job.queue === spec.queue && job.kind === "waiting" && job.jobId !== undefined);
      const jobId = waiting?.jobId;
      if (jobId === undefined) continue;
      const queue = newQueue(spec.queue, PREFIX, opened);
      const before = totalOf(await queue.getJobCounts("waiting", "delayed", "active", "completed", "failed"));
      const again = await queue.add(spec.name, { tampered: true }, { jobId });
      expect(again.id, `${spec.queue}: the stored id is returned`).toBe(jobId);
      const after = totalOf(await queue.getJobCounts("waiting", "delayed", "active", "completed", "failed"));
      expect(after, `${spec.queue}: no second job for a stored id`).toBe(before);
      const stored = await queue.getJob(jobId);
      expect(JSON.stringify(stored?.data), `${spec.queue}: data of the stored job kept`).toBe(waiting?.expectedData);
    }

    // The new release finishes what is left.
    const workers = SPECS.map((spec) => {
      const worker = new Worker<Payload>(
        spec.queue,
        async (job) => {
          recordRun(runs, spec.queue, "new", job, Date.now());
        },
        { connection: connectionOptions(), prefix: PREFIX, concurrency: 4 },
      );
      opened.push(worker);
      return worker;
    });
    await waitFor(() => runs.length >= ALL.length, 30_000, `all ${ALL.length} jobs are done`);
    await Promise.all(workers.map((worker) => worker.close()));

    const byKey = new Map(ALL.map((job) => [job.key, job] as const));
    const doneCount = new Map<string, number>();
    for (const run of runs) doneCount.set(run.key, (doneCount.get(run.key) ?? 0) + 1);

    expect(
      [...doneCount].filter(([, count]) => count !== 1).map(([key]) => key),
      "jobs done more than once, or not at all",
    ).toEqual([]);
    expect(doneCount.size, "every job is done").toBe(ALL.length);
    expect(runs.filter((run) => !byKey.has(run.key)).map((run) => run.key), "runs of unknown jobs").toEqual([]);
    expect(
      runs.filter((run) => run.startedAt < run.dueAt).map((run) => run.key),
      "delayed jobs run before their time",
    ).toEqual([]);
    expect(
      runs.filter((run) => run.data !== byKey.get(run.key)?.expectedData).map((run) => run.key),
      "job data changed",
    ).toEqual([]);

    const retries = runs.filter((run) => run.kind === "retry");
    expect(retries.length, "retrying jobs done").toBe(3 * SPECS.length);
    expect(
      retries.filter((run) => run.by === "new" && run.attemptsMade !== 1).map((run) => run.key),
      "tries counted from the old value (one failure by the old worker)",
    ).toEqual([]);
    expect(
      runs.filter((run) => run.kind === "hold" && run.by === "old").length,
      "held jobs finished by the old worker",
    ).toBe(SPECS.length);

    for (const spec of SPECS) {
      const failed = await newQueue(spec.queue, PREFIX, opened).getFailedCount();
      expect(failed, `${spec.queue}: failed jobs`).toBe(0);
    }
  },
  50_000,
);

it(
  "a job stalled under an old worker that is closed by force is finished by the new worker after the stalled check",
  async () => {
    const QUEUE = "heartbeat";
    const JOB_ID = "stall-job";
    await oldQueue(QUEUE, PREFIX, opened).add("heartbeat-tick", { stall: true }, { jobId: JOB_ID });

    let taken = false;
    const oldWorker = new OldWorker<Payload>(
      QUEUE,
      async () => {
        taken = true;
        // Never finishes: the worker is closed by force while it holds the job.
        await new Promise<void>(() => undefined);
      },
      // Its own check leaves a mark for this long; with the default of 30 s the next worker would wait for that.
      { connection: connectionOptions(), prefix: PREFIX, lockDuration: 1000, stalledInterval: 500 },
    );
    opened.push(oldWorker);
    await waitFor(() => taken, 15_000, "the old worker takes the stalling job");
    await oldWorker.close(true);

    const finished: Payload[] = [];
    const worker = new Worker<Payload>(
      QUEUE,
      async (job) => {
        finished.push(job.data);
      },
      { connection: connectionOptions(), prefix: PREFIX, lockDuration: 1000, stalledInterval: 500 },
    );
    opened.push(worker);
    await waitFor(() => finished.length >= 1, 20_000, "the new worker finishes the stalled job");

    expect(finished).toEqual([{ stall: true }]);
    const job = await newQueue(QUEUE, PREFIX, opened).getJob(JOB_ID);
    expect(await job?.getState(), "the stalled job is completed").toBe("completed");
  },
  40_000,
);
