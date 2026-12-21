/**
 * Worker factory (spec 078 T101, research R17 + R18).
 *
 * The ONE place BullMQ workers are created: every worker module calls
 * `createWorker(name, processor, options)` instead of `new Worker(...)` so
 * all of them share
 *   - the single shared Redis connection config (from lib/queues.ts),
 *   - `failed` + `error` reporting with job name, id and attempt (console
 *     always; the scrubbed error reporter when a DSN is configured),
 *   - shutdown registration — the worker's close joins the registry that
 *     index.ts's shutdown path drains via closeAllWorkers(25000) (R18:
 *     25-second limit). Queues are closed later, by closeAllQueues().
 *
 * Why a registry: workers are created in ~23 worker modules that index.ts
 * imports for their side effects. Shutdown must drain them with a bounded
 * budget before the process exits, without index.ts needing a reference to
 * each worker instance.
 */
import { Worker, type Processor, type WorkerOptions } from "bullmq";
import { redisConnection } from "./queues.js";
import { reportError } from "./instrument.js";

/** A shutdown function: usually `() => worker.close()`. May be async. */
export type ShutdownFn = () => Promise<void> | void;

const shutdownFns: ShutdownFn[] = [];

/** Register a shutdown function. Safe to call at module load (the worker
 * modules do it at creation time). Callers are responsible for not
 * registering the same close twice. */
export function registerForShutdown(fn: ShutdownFn): void {
  shutdownFns.push(fn);
}

/**
 * Run every registered shutdown function, bounded by an overall timeout.
 *
 * - All functions run concurrently; the drain resolves when they have all
 *   settled (early — it does not burn the full budget).
 * - A function that rejects neither rejects the drain nor skips the others
 *   (a failure is logged so it is visible in shutdown logs).
 * - A function that never settles is abandoned after timeoutMs so the
 *   process can still exit (R18).
 */
export async function closeAllWorkers(timeoutMs: number): Promise<void> {
  if (shutdownFns.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    const drains = shutdownFns.map((fn) =>
      Promise.resolve()
        .then(fn)
        .catch((err: unknown) => {
          console.error("[worker-factory] shutdown function failed:", err);
        }),
    );
    await Promise.race([Promise.all(drains), budget]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Create a BullMQ worker with the shared connection, failure + error
 * reporting, and shutdown registration. The caller's options pass through
 * unchanged (concurrency, removeOnComplete, limiter, …); `connection` is
 * fixed to the shared one and cannot be overridden.
 */
export function createWorker<DataType = unknown, ResultType = unknown, NamesType extends string = string>(
  name: string,
  processor: Processor<DataType, ResultType, NamesType>,
  options: Omit<WorkerOptions, "connection"> = {},
): Worker<DataType, ResultType, NamesType> {
  const worker = new Worker<DataType, ResultType, NamesType>(name, processor, {
    ...options,
    connection: redisConnection,
  });

  worker.on("failed", (job, err) => {
    const attempt = job?.attemptsMade ?? 0;
    // eslint-disable-next-line no-console
    console.error(
      `[worker:${name}] job "${job?.name ?? "unknown"}" (id=${job?.id ?? "unknown"}, attempt=${attempt}) failed:`,
      err,
    );
    reportError(err, {
      tags: {
        worker: name,
        job: job?.name ?? "unknown",
        jobId: job?.id ?? "unknown",
      },
      extra: { attempt },
    });
  });

  worker.on("error", (err) => {
    // eslint-disable-next-line no-console
    console.error(`[worker:${name}] worker error:`, err);
    reportError(err, { tags: { worker: name, kind: "worker_error" } });
  });

  // Only the worker joins the drain. The queues of lib/queues.ts are closed
  // by closeAllQueues(), which index.ts runs AFTER the server has closed: a
  // request still being answered while the workers drain must still be able
  // to enqueue its job.
  registerForShutdown(() => worker.close());
  return worker;
}
