import { Queue } from "bullmq";
import { Queue as OldQueue } from "bullmq-v5";
import { parseRedisUrl } from "../../../lib/redis-connection.js";
import type { ScheduleDefinition } from "../../../lib/schedules.js";
import type { ScheduleDeps } from "../reconcile.service.js";

export type Payload = Record<string, unknown>;

/** Anything a test opens and must close again. */
export type Closable = { close(force?: boolean): Promise<unknown> };

export function redisUrl(): string {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL is not set: the test setup starts Redis and exports it");
  return url;
}

export function connectionOptions(): ReturnType<typeof parseRedisUrl> {
  return parseRedisUrl(redisUrl());
}

/** A queue of the release the program ran before the upgrade (`bullmq-v5`). */
export function oldQueue(name: string, prefix: string, opened: Closable[]): OldQueue {
  const queue = new OldQueue(name, { connection: connectionOptions(), prefix });
  opened.push(queue);
  return queue;
}

/** A queue of the release the program runs now (`bullmq`). */
export function newQueue(name: string, prefix: string, opened: Closable[]): Queue {
  const queue = new Queue(name, { connection: connectionOptions(), prefix });
  opened.push(queue);
  return queue;
}

export function passDeps(prefix: string, schedules: readonly ScheduleDefinition[]): ScheduleDeps {
  return { schedules, redisUrl: redisUrl(), prefix };
}

export async function schedulerKeys(queue: Queue): Promise<string[]> {
  return (await queue.getJobSchedulers()).map((scheduler) => scheduler.key).sort();
}

export async function closeAll(opened: Closable[]): Promise<void> {
  // A component closed twice, or one that fails to close, must not hide the result of the test.
  await Promise.allSettled(opened.splice(0).map((item) => item.close()));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls until the condition holds. Fails with `message` when the time runs out. */
export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms: ${message}`);
    await sleep(50);
  }
}

/**
 * The slot a repeating job ran for. BullMQ names such a job `repeat:<key>:<millis>`; any other job id gives NaN.
 */
export function slotOf(jobId: string | undefined): number {
  const last = (jobId ?? "").split(":").pop() ?? "";
  return last === "" ? Number.NaN : Number(last);
}

export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
