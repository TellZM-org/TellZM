import { prisma } from "@axon/db";
import { Worker } from "bullmq";
import { Worker as OldWorker } from "bullmq-v5";
import { afterEach, expect, it } from "vitest";
import { builtIn } from "../../../lib/schedules.js";
import { reconcileSchedules } from "../reconcile.service.js";
import {
  closeAll,
  type Closable,
  connectionOptions,
  newQueue,
  oldQueue,
  passDeps,
  type Payload,
  schedulerKeys,
  slotOf,
  waitFor,
} from "./helpers.js";

const PREFIX = `axon-way-back-test-${process.pid}`;
const QUEUE = "way-back-queue";
const EVERY = 1000;
const MANUAL_NAME = "manual-job";
const MANUAL_DATA = { kind: "manual" };
const MANUAL_BACK = "way-manual-back";
const MANUAL_FORWARD = "way-manual-forward";

// The calls the old program makes at its start, as before the upgrade.
const OLD_CALLS = [
  { name: "way-tick-a", jobId: "way-tick-a", data: { kind: "a" } },
  { name: "way-tick-b", jobId: "way-tick-b", data: { kind: "b", label: "second" } },
];

const SCHEDULES = OLD_CALLS.map((call) =>
  builtIn({
    queue: QUEUE,
    name: call.name,
    jobId: call.jobId,
    data: call.data,
    timing: { every: EVERY },
    options: { removeOnComplete: 50, removeOnFail: 50 },
  }),
);

type Run = { by: "old" | "new"; id: string; name: string; data: string; slot: number };

const opened: Closable[] = [];

afterEach(async () => {
  await closeAll(opened);
});

function runOf(by: "old" | "new", job: { id?: string; name: string; data: Payload }): Run {
  return {
    by,
    id: job.id ?? "",
    name: job.name,
    data: JSON.stringify(job.data),
    slot: slotOf(job.id),
  };
}

/** What the old program's start does: one repeating job per schedule, added as it always added them. */
async function oldProgramStart(): Promise<void> {
  const queue = oldQueue(QUEUE, PREFIX, opened);
  for (const call of OLD_CALLS) {
    await queue.add(call.name, call.data, {
      jobId: call.jobId,
      repeat: { every: EVERY },
      removeOnComplete: 50,
      removeOnFail: 50,
    });
  }
}

async function runNewWorker(manualId?: string): Promise<Run[]> {
  const runs: Run[] = [];
  const worker = new Worker<Payload>(
    QUEUE,
    async (job) => {
      runs.push(runOf("new", job));
    },
    { connection: connectionOptions(), prefix: PREFIX },
  );
  opened.push(worker);
  await waitForRuns(runs, manualId, "the new worker runs the schedules");
  await worker.close();
  return runs;
}

async function runOldWorker(manualId?: string): Promise<Run[]> {
  const runs: Run[] = [];
  const worker = new OldWorker<Payload>(
    QUEUE,
    async (job) => {
      runs.push(runOf("old", job));
    },
    { connection: connectionOptions(), prefix: PREFIX },
  );
  opened.push(worker);
  await waitForRuns(runs, manualId, "the old worker runs the schedules");
  await worker.close();
  return runs;
}

async function waitForRuns(runs: Run[], manualId: string | undefined, message: string): Promise<void> {
  await waitFor(
    () =>
      OLD_CALLS.every((call) => runs.filter((run) => run.name === call.name).length >= 3) &&
      (manualId === undefined || runs.some((run) => run.id === manualId)),
    25_000,
    message,
  );
}

function expectScheduleRuns(runs: Run[], phase: string): void {
  for (const call of OLD_CALLS) {
    const own = runs.filter((run) => run.name === call.name);
    expect(own.length, `${phase}: ${call.name} runs`).toBeGreaterThanOrEqual(3);
    expect(
      own.filter((run) => run.data !== JSON.stringify(call.data)).length,
      `${phase}: ${call.name} runs with its data`,
    ).toBe(0);
    expect(own.every((run) => Number.isFinite(run.slot)), `${phase}: ${call.name} slot times`).toBe(true);

    const slots = own.map((run) => run.slot);
    expect(new Set(slots).size, `${phase}: ${call.name} runs once per slot`).toBe(slots.length);
    const sorted = [...slots].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      const gap = (sorted[i] ?? 0) - (sorted[i - 1] ?? 0);
      expect(gap, `${phase}: ${call.name} runs at least once per interval`).toBeGreaterThanOrEqual(EVERY);
      expect(gap % EVERY, `${phase}: ${call.name} runs on the interval`).toBe(0);
    }
  }
}

async function expectOneEntryPerSchedule(phase: string): Promise<void> {
  expect(await schedulerKeys(newQueue(QUEUE, PREFIX, opened)), `${phase}: one entry per schedule`).toEqual(
    SCHEDULES.map((schedule) => schedule.key).sort(),
  );
}

it(
  "schedules carried over run with their data under the old release again, and forward again with the same result",
  async () => {
    // Forward: the old program's entries are carried over, and the new worker runs them.
    await oldProgramStart();
    await reconcileSchedules(prisma, { scope: "all" }, passDeps(PREFIX, SCHEDULES));
    await expectOneEntryPerSchedule("carried over");
    const forward = await runNewWorker();
    expectScheduleRuns(forward, "carried over, new worker");

    // Way back: the old program starts again, and the old worker runs the schedules and a job added by the new release.
    await oldProgramStart();
    await expectOneEntryPerSchedule("way back");
    await newQueue(QUEUE, PREFIX, opened).add(MANUAL_NAME, MANUAL_DATA, { jobId: MANUAL_BACK });
    const back = await runOldWorker(MANUAL_BACK);
    expectScheduleRuns(back, "way back, old worker");
    const manualBack = back.find((run) => run.id === MANUAL_BACK);
    expect(manualBack?.by, "the job added by the new release is done by the old worker").toBe("old");
    expect(manualBack?.data).toBe(JSON.stringify(MANUAL_DATA));

    // Forward again: the new release takes over the entries of the old program once more.
    await reconcileSchedules(prisma, { scope: "all" }, passDeps(PREFIX, SCHEDULES));
    await expectOneEntryPerSchedule("forward again");
    await newQueue(QUEUE, PREFIX, opened).add(MANUAL_NAME, MANUAL_DATA, { jobId: MANUAL_FORWARD });
    const forwardAgain = await runNewWorker(MANUAL_FORWARD);
    expectScheduleRuns(forwardAgain, "forward again, new worker");
    const manualForward = forwardAgain.find((run) => run.id === MANUAL_FORWARD);
    expect(manualForward?.by, "the job added by the new release is done by the new worker").toBe("new");
  },
  50_000,
);
