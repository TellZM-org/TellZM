/**
 * BullMQ helpers for the google-sheets-sync queue.
 *
 * Each active pull mapping has one repeating schedule, keyed by lib/schedules.ts (googleSheetsSchedule), so
 * registering it again on a restart or an interval change replaces the stored entry.
 */
import type { PrismaClient } from "@prisma/client";
import { googleSheetsSyncQueue } from "../../lib/queues.js";
import { googleSheetsSchedule, registerSchedule } from "../../lib/schedules.js";
import { scheduleWish, type ScheduleWish } from "./schedule-rule.js";

/** Rounds of reading the database and applying what it says, before the loop gives up. */
const ROUNDS = 5;

/** Every key a schedule of this sync can have: one per allowed interval, as earlier releases stored them. */
function scheduleKeysOf(mappingId: string): Set<string> {
  const keys = new Set<string>();
  for (let minutes = 5; minutes <= 1440; minutes += 5) {
    keys.add(googleSheetsSchedule(mappingId, minutes).key);
  }
  return keys;
}

/** The keys of the schedules of one sync: found by its data, or by a key of an allowed interval (old entries carry no data). */
async function storedKeysOfSync(mappingId: string): Promise<string[]> {
  const keys = scheduleKeysOf(mappingId);
  const schedulers = await googleSheetsSyncQueue.getJobSchedulers();
  return schedulers
    .filter((scheduler) => keys.has(scheduler.key) || mappingIdOf(scheduler.template?.data) === mappingId)
    .map((scheduler) => scheduler.key);
}

function mappingIdOf(data: unknown): unknown {
  return typeof data === "object" && data !== null && "mappingId" in data ? data.mappingId : undefined;
}

export async function addRepeatableSync(mappingId: string, intervalMinutes: number): Promise<void> {
  const definition = googleSheetsSchedule(mappingId, intervalMinutes);
  await registerSchedule(googleSheetsSyncQueue, definition);
  // The new schedule is registered before the others are removed, so during a change the sync has one. Two calls at
  // once can still remove each other's schedule: bringScheduleInLine reads the database again and corrects that.
  for (const key of await storedKeysOfSync(mappingId)) {
    if (key !== definition.key) await googleSheetsSyncQueue.removeJobScheduler(key);
  }
}

export async function removeRepeatableSync(mappingId: string): Promise<void> {
  for (const key of await storedKeysOfSync(mappingId)) {
    await googleSheetsSyncQueue.removeJobScheduler(key);
  }
}

/**
 * Makes the schedules of one mapping match the database. Callers write the database first, then call this.
 *
 * The database is the truth. Each round reads the row, applies what it says, and reads again: if a concurrent
 * change moved the row meanwhile, the next round applies that. The last reader after the last writer ends with
 * the right state. Gives up after ROUNDS; the pass at start and the second pass repair what is left.
 */
export async function bringScheduleInLine(prisma: PrismaClient, mappingId: string): Promise<void> {
  for (let round = 0; round < ROUNDS; round += 1) {
    const wish = await wishOf(prisma, mappingId);
    await applyWish(mappingId, wish);
    const after = await wishOf(prisma, mappingId);
    if (JSON.stringify(after) === JSON.stringify(wish)) return;
  }
  // eslint-disable-next-line no-console
  console.warn(`[google-sheets-sync] the schedule of ${mappingId} kept changing; the next start puts it right`);
}

async function wishOf(prisma: PrismaClient, mappingId: string): Promise<ScheduleWish> {
  const row = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
    select: { direction: true, status: true, config: true },
  });
  return row ? scheduleWish(row) : { kind: "none" };
}

async function applyWish(mappingId: string, wish: ScheduleWish): Promise<void> {
  if (wish.kind === "every") {
    await addRepeatableSync(mappingId, wish.minutes);
  } else {
    await removeRepeatableSync(mappingId);
  }
}

export async function enqueueImmediateSync(mappingId: string): Promise<void> {
  await googleSheetsSyncQueue.add(
    "sync",
    { mappingId },
    {
      jobId: `immediate:${mappingId}:${Date.now()}`,
      removeOnComplete: 20,
      removeOnFail: 20,
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
    },
  );
}
