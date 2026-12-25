import { prisma } from "@axon/db";
import { Queue } from "bullmq";
import { afterEach, expect, it, vi } from "vitest";
import { builtIn, registerSchedule, type ScheduleDefinition } from "../../../lib/schedules.js";
import { reconcileSchedules, type ScheduleFinding, type ScheduleReport } from "../reconcile.service.js";
import { closeAll, type Closable, newQueue, passDeps, schedulerKeys } from "./helpers.js";

const PREFIX = `axon-interrupted-test-${process.pid}`;
const QUEUES = ["heartbeat", "process-sla"];

const ONE = builtIn({
  queue: "heartbeat",
  name: "heartbeat-tick",
  jobId: "heartbeat-tick",
  data: { kind: "ping" },
  timing: { every: 300_000 },
  options: { removeOnComplete: 100, removeOnFail: 100 },
});
const CRON = builtIn({
  queue: "heartbeat",
  name: "cron-tick",
  jobId: null,
  data: { kind: "cron" },
  timing: { pattern: "0 * * * *" },
});
const SLA = builtIn({
  queue: "process-sla",
  name: "check-sla",
  jobId: "process-sla-recurring",
  data: {},
  timing: { every: 1_800_000 },
  options: { removeOnComplete: 10, removeOnFail: 10 },
});
// Stored before each run, not expected: a pass removes it.
const RETIRED = builtIn({
  queue: "heartbeat",
  name: "retired-tick",
  jobId: "retired-tick",
  data: { kind: "retired" },
  timing: { every: 60_000 },
});
const SCHEDULES = [ONE, CRON, SLA];

// The order of a pass's writes: each expected schedule is registered, then each stored one is removed.
const WRITE_ORDER = [ONE.key, CRON.key, SLA.key, RETIRED.key];

const realUpsert = Queue.prototype.upsertJobScheduler;
const realRemove = Queue.prototype.removeJobScheduler;

const opened: Closable[] = [];
const queues = new Map<string, Queue>();

afterEach(async () => {
  vi.restoreAllMocks();
  queues.clear();
  await closeAll(opened);
});

function queueFor(name: string): Queue {
  const existing = queues.get(name);
  if (existing) return existing;
  const queue = newQueue(name, PREFIX, opened);
  queues.set(name, queue);
  return queue;
}

function pass(schedules: readonly ScheduleDefinition[] = SCHEDULES): Promise<ScheduleReport> {
  return reconcileSchedules(prisma, { scope: "all" }, passDeps(PREFIX, schedules));
}

/** Brings the stored state back to the start: no schedule, then the one that is retired. */
async function resetState(): Promise<void> {
  for (const name of QUEUES) {
    const queue = queueFor(name);
    for (const scheduler of await queue.getJobSchedulers()) {
      await queue.removeJobScheduler(scheduler.key);
    }
  }
  await registerSchedule(queueFor("heartbeat"), RETIRED);
}

/** Everything the pass wrote, one entry per schedule, without the times that depend on the clock. */
async function snapshot(): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (const name of QUEUES) {
    for (const scheduler of await queueFor(name).getJobSchedulers()) {
      rows.push({
        queue: name,
        key: scheduler.key,
        name: scheduler.name,
        every: scheduler.every ?? null,
        pattern: scheduler.pattern ?? null,
        data: scheduler.template?.data ?? null,
        opts: scheduler.template?.opts ?? null,
      });
    }
  }
  return rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** Counts the writes of a pass and fails write number `cutAt`, as the program's Redis would. */
function spyWrites(cutAt: number): { writes: () => number } {
  let writes = 0;
  const step = (): void => {
    writes += 1;
    if (writes === cutAt) throw new Error(`write ${cutAt} is cut by the test`);
  };
  vi.spyOn(Queue.prototype, "upsertJobScheduler").mockImplementation(function (
    this: Queue,
    ...args: Parameters<typeof realUpsert>
  ) {
    step();
    return realUpsert.apply(this, args);
  });
  vi.spyOn(Queue.prototype, "removeJobScheduler").mockImplementation(function (
    this: Queue,
    ...args: Parameters<typeof realRemove>
  ) {
    step();
    return realRemove.apply(this, args);
  });
  return { writes: () => writes };
}

async function passCut(cutAt: number): Promise<{ cut: boolean; failedKeys: string[] }> {
  const counter = spyWrites(cutAt);
  let findings: ScheduleFinding[];
  try {
    findings = (await pass()).findings;
  } finally {
    vi.restoreAllMocks();
  }
  return {
    cut: counter.writes() >= cutAt,
    failedKeys: findings.filter((finding) => finding.state === "failed").map((finding) => finding.key),
  };
}

it(
  "a pass cut after any write, then repeated, ends in the state of a pass that was never cut",
  async () => {
    await resetState();
    const full = await pass();
    expect(full.counts.failed, "the uninterrupted pass").toBe(0);
    const expected = await snapshot();
    expect(expected.length, "the uninterrupted pass leaves the expected schedules").toBe(SCHEDULES.length);

    let cuts = 0;
    for (let write = 1; ; write += 1) {
      await resetState();
      const interrupted = await passCut(write);
      if (!interrupted.cut) {
        expect(await snapshot(), "a pass that is not cut").toEqual(expected);
        break;
      }
      cuts += 1;
      expect(interrupted.failedKeys, `cut at write ${write}`).toEqual([WRITE_ORDER[write - 1]]);

      const repeated = await pass();
      expect(repeated.counts.failed, `the repeat after write ${write}`).toBe(0);
      expect(await snapshot(), `the repeat after write ${write}`).toEqual(expected);
    }

    expect(cuts, "writes that were cut").toBe(WRITE_ORDER.length);
    expect(await schedulerKeys(queueFor("heartbeat"))).toEqual([CRON.key, ONE.key].sort());
    expect(await schedulerKeys(queueFor("process-sla"))).toEqual([SLA.key]);
  },
  50_000,
);

it(
  "a schedule that cannot be registered is failed with its key and reason, and the others are registered",
  async () => {
    const BAD = builtIn({
      queue: "process-sla",
      name: "bad-sla",
      jobId: "bad-sla",
      data: {},
      timing: { every: 60_000 },
    });
    const reason = "the test refuses this registration";
    vi.spyOn(Queue.prototype, "upsertJobScheduler").mockImplementation(function (
      this: Queue,
      ...args: Parameters<typeof realUpsert>
    ) {
      if (args[0] === BAD.key) throw new Error(reason);
      return realUpsert.apply(this, args);
    });

    const report = await pass([ONE, BAD, SLA]);
    vi.restoreAllMocks();

    expect(report.counts.failed).toBe(1);
    expect(
      report.findings.filter((finding) => finding.state === "failed").map((finding) => ({
        key: finding.key,
        message: finding.message,
      })),
    ).toEqual([{ key: BAD.key, message: reason }]);
    expect(report.findings.filter((finding) => finding.key !== BAD.key).map((finding) => finding.state)).toEqual([
      "missing",
      "missing",
    ]);
    expect(await schedulerKeys(queueFor("heartbeat"))).toEqual([ONE.key]);
    expect(await schedulerKeys(queueFor("process-sla"))).toEqual([SLA.key]);
  },
  30_000,
);
