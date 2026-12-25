import { createHash } from "node:crypto";
import type { Queue } from "bullmq";

export type ScheduleTiming = { every: number } | { pattern: string };

export type ScheduleSource = { kind: "built-in" } | { kind: "google-sheets"; mappingId: string };

export type ScheduleOptions = { removeOnComplete?: number; removeOnFail?: number };

export type ScheduleDefinition = {
  queue: string;
  key: string;
  name: string;
  data: Record<string, unknown>;
  timing: ScheduleTiming;
  options: ScheduleOptions;
  source: ScheduleSource;
};

/** Any queue object of the program: only the scheduler call is used. */
export type ScheduleQueue = Pick<Queue, "upsertJobScheduler">;

/**
 * The key BullMQ 5 stores a repeating job under. Version 6 finds an entry of an older release by this key,
 * so a schedule that gets another key would run twice while both releases run. Never change this formula.
 */
export function scheduleKey(name: string, jobId: string | null, timing: ScheduleTiming): string {
  const suffix = "every" in timing ? String(timing.every) : timing.pattern;
  return createHash("md5").update(`${name}:${jobId ?? ""}:::${suffix}`).digest("hex");
}

/** The first moment of the next interval, as BullMQ 5 computes it. */
export function nextMultiple(every: number, now: number = Date.now()): number {
  return (Math.floor(now / every) + 1) * every;
}

/** Brings one schedule in line with its definition: the same key replaces the stored entry, data included. */
export async function registerSchedule(queue: ScheduleQueue, definition: ScheduleDefinition): Promise<void> {
  const { timing } = definition;
  // Version 6 runs a new interval schedule at once unless it has a start date. Version 5 waited for the next
  // multiple, and the schedules must keep that rhythm.
  const repeat = "every" in timing
    ? { every: timing.every, startDate: nextMultiple(timing.every) }
    : { pattern: timing.pattern };
  await queue.upsertJobScheduler(definition.key, repeat, {
    name: definition.name,
    data: definition.data,
    opts: definition.options,
  });
}

/** A schedule of the program itself. `key` defaults to the version 5 key; a schedule that never had one passes its own. */
export function builtIn(spec: {
  queue: string;
  name: string;
  jobId: string | null;
  data: Record<string, unknown>;
  timing: ScheduleTiming;
  options?: ScheduleOptions;
  key?: string;
}): ScheduleDefinition {
  return {
    queue: spec.queue,
    key: spec.key ?? scheduleKey(spec.name, spec.jobId, spec.timing),
    name: spec.name,
    data: spec.data,
    timing: spec.timing,
    options: spec.options ?? {},
    source: { kind: "built-in" },
  };
}

export const GOOGLE_SHEETS_QUEUE = "google-sheets-sync";

export function googleSheetsSchedule(mappingId: string, intervalMinutes: number): ScheduleDefinition {
  const jobId = `mapping:${mappingId}`;
  const timing: ScheduleTiming = { every: intervalMinutes * 60_000 };
  return {
    queue: GOOGLE_SHEETS_QUEUE,
    key: scheduleKey("sync", jobId, timing),
    name: "sync",
    data: { mappingId },
    timing,
    options: { removeOnComplete: 20, removeOnFail: 20 },
    source: { kind: "google-sheets", mappingId },
  };
}

export function isAllowedSheetsInterval(minutes: unknown): minutes is number {
  return typeof minutes === "number" && Number.isInteger(minutes) && minutes % 5 === 0 && minutes >= 5 && minutes <= 1440;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const CORE_SCHEDULES: readonly ScheduleDefinition[] = [
  builtIn({
    queue: "heartbeat",
    name: "heartbeat-tick",
    jobId: "heartbeat-tick",
    data: { kind: "ping" },
    timing: { every: 5 * 60 * 1000 },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "integration-schedule",
    name: "integration-schedule-tick",
    jobId: "integration-schedule-tick",
    data: { kind: "tick" },
    timing: { every: 30 * 1000 },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "page-schedule",
    name: "check-schedules",
    jobId: null,
    data: {},
    timing: { every: 60 * 1000 },
  }),
  builtIn({
    queue: "process-sla",
    name: "check-sla",
    jobId: "process-sla-recurring",
    data: {},
    timing: { every: 30 * 60 * 1000 },
    options: { removeOnComplete: 10, removeOnFail: 10 },
  }),
  builtIn({
    queue: "wiki-staleness",
    name: "check-staleness",
    jobId: null,
    data: {},
    timing: { every: DAY_MS },
  }),
  builtIn({
    queue: "process-metrics",
    name: "process-metrics-daily",
    jobId: "process-metrics-daily",
    data: { kind: "daily-rollup" },
    timing: { every: DAY_MS },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "mcp-retention",
    name: "mcp-retention-daily",
    jobId: "mcp-retention-daily",
    data: { kind: "retention-sweep" },
    timing: { every: DAY_MS },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "soft-delete-purge",
    name: "soft-delete-purge-daily",
    jobId: "soft-delete-purge-daily",
    data: { kind: "purge" },
    timing: { every: DAY_MS },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "draft-revision-prune",
    name: "draft-revision-prune-daily",
    jobId: "draft-revision-prune-daily",
    data: { kind: "prune-sweep" },
    timing: { every: DAY_MS },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "data-export",
    name: "expire-sweep",
    jobId: "data-export-expire-sweep",
    data: { kind: "expire-sweep" },
    timing: { every: DAY_MS },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "invite-expiry",
    name: "invite-expiry-daily",
    jobId: "invite-expiry-daily",
    data: { kind: "sweep" },
    timing: { every: DAY_MS },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "auth-cleanup",
    name: "auth-cleanup-daily",
    jobId: "auth-cleanup-daily",
    data: { kind: "sweep" },
    timing: { every: DAY_MS },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
  builtIn({
    queue: "workflow-schedule",
    name: "workflow-schedule-tick",
    jobId: null,
    key: "workflow-schedule-tick",
    data: {},
    timing: { every: 60_000 },
  }),
  builtIn({
    queue: "report-snapshots",
    name: "report-snapshot-tick",
    jobId: "report-snapshot-tick",
    data: { kind: "tick" },
    timing: { every: 5 * 60 * 1000 },
    options: { removeOnComplete: 100, removeOnFail: 100 },
  }),
];
