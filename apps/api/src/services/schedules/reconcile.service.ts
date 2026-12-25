/**
 * Compares the repeating jobs stored in Redis with those that should exist, and repairs them.
 *
 * The built-in schedules come from the edition's list; the Google Sheets schedules come from the database.
 * inspectSchedules changes nothing, with one exception: BullMQ's getJobSchedulers removes an entry that has no
 * stored details at all (a damaged one) while it reads the list. reconcileSchedules registers what is expected,
 * removes what is not, and returns the states as they were before the change.
 */
import type { PrismaClient } from "@prisma/client";
import { Queue, type JobSchedulerJson, type QueueOptions } from "bullmq";
import { Redis } from "ioredis";
import { getLoadedEdition } from "../../edition/load.js";
import { reportError } from "../../lib/instrument.js";
import { parseRedisUrl } from "../../lib/redis-connection.js";
import {
  GOOGLE_SHEETS_QUEUE,
  googleSheetsSchedule,
  registerSchedule,
  type ScheduleDefinition,
  type ScheduleTiming,
} from "../../lib/schedules.js";
import { scheduleWish } from "../google-sheets/schedule-rule.js";

/** How long Redis may take to connect and answer the first command. */
const CONNECT_LIMIT_MS = 10_000;

/** Rounds of reading the Google Sheets plan again after the writes, before the pass stops settling. */
const SETTLE_ROUNDS = 5;

export type ScheduleState = "ok" | "incomplete" | "missing" | "unexpected" | "failed";

export type ScheduleFinding = {
  queue: string;
  key: string;
  name: string;
  source: { kind: "built-in" } | { kind: "google-sheets"; mappingId: string } | { kind: "unknown" };
  timing: { every: number } | { pattern: string } | null;
  nextRun: string | null;
  state: ScheduleState;
  message?: string;
};

export type ScheduleReport = { findings: ScheduleFinding[]; counts: Record<ScheduleState, number> };

export type ScheduleDeps = { schedules?: readonly ScheduleDefinition[]; redisUrl?: string; prefix?: string };

type Scope = "all" | "google-sheets";

type Stored = { queue: string; scheduler: JobSchedulerJson };

type Planned = {
  finding: ScheduleFinding;
  register?: ScheduleDefinition;
  remove?: { queue: string; key: string };
};

type SheetsPlan = {
  definitions: ScheduleDefinition[];
  invalid: { mappingId: string; minutes: string }[];
};

type Session = { redis: Redis; prefix: string | undefined; queues: Map<string, Queue> };

const STATES: readonly ScheduleState[] = ["ok", "incomplete", "missing", "unexpected", "failed"];

export async function inspectSchedules(db: PrismaClient, deps: ScheduleDeps = {}): Promise<ScheduleReport> {
  return run(db, "all", deps, false);
}

export async function reconcileSchedules(
  db: PrismaClient,
  options: { scope: Scope },
  deps: ScheduleDeps = {},
): Promise<ScheduleReport> {
  return run(db, options.scope, deps, true);
}

async function run(db: PrismaClient, scope: Scope, deps: ScheduleDeps, change: boolean): Promise<ScheduleReport> {
  const schedules: readonly ScheduleDefinition[] =
    scope === "all" ? (deps.schedules ?? getLoadedEdition().schedules) : [];
  const queues =
    scope === "all"
      ? uniqueQueues([...schedules.map((definition) => definition.queue), GOOGLE_SHEETS_QUEUE])
      : [GOOGLE_SHEETS_QUEUE];

  const session = await openSession(deps);
  try {
    // Redis is read before the database. A sync changed between the two reads is then corrected by the settling
    // after the writes. Read the other way round, a schedule created in between would be stored but not expected,
    // and this pass would remove it.
    const stored = await readStored(session, queues);
    const sheets = await readSheetsPlan(db);

    const planned = plan(schedules, sheets, stored);
    if (change) {
      await apply(session, planned);
      planned.push(...(await settleSheets(db, session, sheets.definitions)));
    }

    const findings = planned.map((item) => item.finding);
    const report: ScheduleReport = { findings, counts: countStates(findings) };
    if (change) logReport(report);
    return report;
  } finally {
    await closeSession(session);
  }
}

// ─── connection ─────────────────────────────────────────────

async function openSession(deps: ScheduleDeps): Promise<Session> {
  const url = deps.redisUrl ?? process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL is not set: the schedules cannot be compared without Redis");
  const redis = new Redis({
    ...parseRedisUrl(url),
    lazyConnect: true,
    connectTimeout: 5000,
    // A server that accepts the connection and never answers must not hold a command for ever.
    commandTimeout: CONNECT_LIMIT_MS,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  // Without a listener the error would end the process. connect() itself only says "Connection is closed", so
  // the reason is kept for the caller.
  let reason: Error | undefined;
  redis.on("error", (err: Error) => {
    reason = err;
  });
  // connect() waits for the server's first answer, which a silent server never gives.
  let limitError: Error | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      limitError = new Error(`Redis did not answer within ${CONNECT_LIMIT_MS / 1000} seconds`);
      redis.disconnect();
      reject(limitError);
    }, CONNECT_LIMIT_MS);
  });
  try {
    await Promise.race([redis.connect(), limit]);
  } catch (err) {
    redis.disconnect();
    throw limitError ?? reason ?? err;
  } finally {
    clearTimeout(timer);
  }
  return { redis, prefix: deps.prefix, queues: new Map() };
}

function queueOf(session: Session, name: string): Queue {
  const existing = session.queues.get(name);
  if (existing) return existing;
  const options: QueueOptions = { connection: session.redis, skipMetasUpdate: true };
  if (session.prefix !== undefined) options.prefix = session.prefix;
  const queue = new Queue(name, options);
  session.queues.set(name, queue);
  return queue;
}

async function closeSession(session: Session): Promise<void> {
  await Promise.all([...session.queues.values()].map((queue) => queue.close().catch(() => undefined)));
  session.redis.disconnect();
}

// ─── reading ────────────────────────────────────────────────

async function readStored(session: Session, queues: readonly string[]): Promise<Stored[]> {
  const stored: Stored[] = [];
  for (const queue of queues) {
    for (const scheduler of await queueOf(session, queue).getJobSchedulers()) {
      stored.push({ queue, scheduler });
    }
  }
  return stored;
}

async function readSheetsPlan(db: PrismaClient): Promise<SheetsPlan> {
  const rows = await db.integrationMapping.findMany({
    where: {
      direction: "INBOUND",
      status: { notIn: ["paused", "orphan"] },
      integration: { provider: "GOOGLE_SHEETS" },
    },
    select: { id: true, direction: true, status: true, config: true },
  });
  const sheets: SheetsPlan = { definitions: [], invalid: [] };
  for (const row of rows) {
    const wish = scheduleWish(row);
    if (wish.kind === "none") continue;
    if (wish.kind === "invalid") {
      sheets.invalid.push({ mappingId: row.id, minutes: wish.minutes });
      continue;
    }
    sheets.definitions.push(googleSheetsSchedule(row.id, wish.minutes));
  }
  return sheets;
}

// ─── comparison ─────────────────────────────────────────────

function plan(schedules: readonly ScheduleDefinition[], sheets: SheetsPlan, stored: readonly Stored[]): Planned[] {
  const expected = [...schedules, ...sheets.definitions];
  const expectedIds = new Set(expected.map((definition) => idOf(definition.queue, definition.key)));
  const storedById = new Map<string, Stored>(
    stored.map((item): [string, Stored] => [idOf(item.queue, item.scheduler.key), item]),
  );

  const planned: Planned[] = [];
  for (const definition of expected) {
    const found = storedById.get(idOf(definition.queue, definition.key));
    if (!found) {
      planned.push({ finding: findingOf(definition, "missing", null), register: definition });
      continue;
    }
    const state: ScheduleState = matches(definition, found.scheduler) ? "ok" : "incomplete";
    planned.push({
      finding: findingOf(definition, state, isoOrNull(found.scheduler.next)),
      register: definition,
    });
  }
  for (const item of stored) {
    if (expectedIds.has(idOf(item.queue, item.scheduler.key))) continue;
    planned.push({
      finding: unexpectedFinding(item),
      remove: { queue: item.queue, key: item.scheduler.key },
    });
  }
  for (const invalid of sheets.invalid) {
    planned.push({ finding: invalidSheetsFinding(invalid) });
  }
  return planned;
}

function matches(definition: ScheduleDefinition, scheduler: JobSchedulerJson): boolean {
  if (scheduler.name !== definition.name) return false;
  // BullMQ does not store empty data, so a schedule with `{}` comes back without any.
  if (!sameValue(scheduler.template?.data ?? {}, definition.data)) return false;
  if (!sameValue(scheduler.template?.opts?.removeOnComplete, definition.options.removeOnComplete)) return false;
  if (!sameValue(scheduler.template?.opts?.removeOnFail, definition.options.removeOnFail)) return false;
  return sameTiming(definition.timing, scheduler);
}

function sameTiming(timing: ScheduleTiming, scheduler: JobSchedulerJson): boolean {
  if ("every" in timing) return scheduler.every === timing.every && scheduler.pattern === undefined;
  return scheduler.pattern === timing.pattern && scheduler.every === undefined;
}

/** Equal as JSON, whatever the order of the keys. */
function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const parts = Object.entries(value)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

// ─── findings ───────────────────────────────────────────────

function findingOf(definition: ScheduleDefinition, state: ScheduleState, nextRun: string | null): ScheduleFinding {
  return {
    queue: definition.queue,
    key: definition.key,
    name: definition.name,
    source: definition.source,
    timing: definition.timing,
    nextRun,
    state,
  };
}

function unexpectedFinding({ queue, scheduler }: Stored): ScheduleFinding {
  return {
    queue,
    key: scheduler.key,
    name: scheduler.name,
    source: sourceOfData(scheduler.template?.data),
    timing: timingOf(scheduler),
    nextRun: isoOrNull(scheduler.next),
    state: "unexpected",
  };
}

function invalidSheetsFinding(invalid: SheetsPlan["invalid"][number]): ScheduleFinding {
  return {
    queue: GOOGLE_SHEETS_QUEUE,
    key: "",
    name: "sync",
    source: { kind: "google-sheets", mappingId: invalid.mappingId },
    timing: null,
    nextRun: null,
    state: "failed",
    message: `sync ${invalid.mappingId} has interval ${invalid.minutes} minutes; only a multiple of 5 between 5 and 1440 is allowed`,
  };
}

function sourceOfData(data: unknown): ScheduleFinding["source"] {
  if (typeof data === "object" && data !== null && "mappingId" in data && typeof data.mappingId === "string") {
    return { kind: "google-sheets", mappingId: data.mappingId };
  }
  return { kind: "unknown" };
}

function timingOf(scheduler: JobSchedulerJson): ScheduleFinding["timing"] {
  if (scheduler.every !== undefined) return { every: scheduler.every };
  if (scheduler.pattern !== undefined) return { pattern: scheduler.pattern };
  return null;
}

function isoOrNull(ms: number | undefined): string | null {
  return ms !== undefined && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function countStates(findings: readonly ScheduleFinding[]): Record<ScheduleState, number> {
  const counts: Record<ScheduleState, number> = { ok: 0, incomplete: 0, missing: 0, unexpected: 0, failed: 0 };
  for (const finding of findings) counts[finding.state] += 1;
  return counts;
}

// ─── changing ───────────────────────────────────────────────

/**
 * Brings the Google Sheets schedules in line with the database as it is after the writes, and repeats until the
 * database and the last plan agree. The read comes AFTER the writes: a sync changed while the writes ran is then
 * seen here and gets its schedule now. Read before them, that change would wait for the next pass.
 * The findings it returns are the ones of the changes it made, with the states before those changes.
 */
async function settleSheets(
  db: PrismaClient,
  session: Session,
  applied: readonly ScheduleDefinition[],
): Promise<Planned[]> {
  const found: Planned[] = [];
  let last = applied;
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    const now = (await readSheetsPlan(db)).definitions;
    const changes = diffSheets(last, now);
    if (changes.length === 0) break;
    await apply(session, changes);
    found.push(...changes);
    last = now;
  }
  return found;
}

function diffSheets(before: readonly ScheduleDefinition[], after: readonly ScheduleDefinition[]): Planned[] {
  const beforeKeys = new Set(before.map((definition) => definition.key));
  const afterKeys = new Set(after.map((definition) => definition.key));
  const changes: Planned[] = [];
  for (const definition of after) {
    if (!beforeKeys.has(definition.key)) {
      changes.push({ finding: findingOf(definition, "missing", null), register: definition });
    }
  }
  for (const definition of before) {
    if (!afterKeys.has(definition.key)) {
      changes.push({
        finding: findingOf(definition, "unexpected", null),
        remove: { queue: definition.queue, key: definition.key },
      });
    }
  }
  return changes;
}

async function apply(session: Session, planned: Planned[]): Promise<void> {
  for (const item of planned) {
    try {
      if (item.register) await registerSchedule(queueOf(session, item.register.queue), item.register);
      if (item.remove) await queueOf(session, item.remove.queue).removeJobScheduler(item.remove.key);
    } catch (err) {
      // The connection is gone: nothing else can be done here, so the whole pass fails.
      if (session.redis.status !== "ready") throw err;
      item.finding = { ...item.finding, state: "failed", message: messageOf(err) };
    }
  }
}

function logReport(report: ScheduleReport): void {
  for (const finding of report.findings) {
    if (finding.state === "ok") continue;
    const source = finding.source.kind === "google-sheets" ? `mapping=${finding.source.mappingId}` : finding.name;
    const suffix = finding.message ? `: ${finding.message}` : "";
    // eslint-disable-next-line no-console
    console.log(`[schedules] ${finding.state} ${finding.queue} ${source} key=${finding.key}${suffix}`);
    if (finding.state === "failed") {
      reportError(new Error(finding.message ?? "schedule failed"), {
        tags: { queue: finding.queue, kind: "schedule" },
      });
    }
  }
  const counts = STATES.map((state) => `${report.counts[state]} ${state}`).join(", ");
  // eslint-disable-next-line no-console
  console.log(`[schedules] ${report.findings.length} schedules: ${counts}`);
}

// ─── helpers ────────────────────────────────────────────────

function idOf(queue: string, key: string): string {
  return `${queue}/${key}`;
}

function uniqueQueues(names: readonly string[]): string[] {
  return [...new Set(names)];
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
