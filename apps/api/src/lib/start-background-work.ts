/**
 * Brings the repeating jobs in line with their schedules, then starts the workers, then runs one more pass for
 * the Google Sheets schedules.
 *
 * The order is the point. A BullMQ 6 worker that takes a job of a schedule stored by an older release, before
 * that schedule is registered again, writes the next job without its data, and the Google Sheets sync then
 * fails. So no worker loads until one full pass has succeeded.
 */

export type BackgroundWorkScope = "all" | "google-sheets";

export type BackgroundWorkTimes = {
  /** The pause after the first failed pass; it doubles after each further failure. */
  firstRetryMs: number;
  /** The longest pause between two tries. */
  maxRetryMs: number;
  /** From the moment the workers have loaded to the second pass. */
  secondPassMs: number;
};

export type BackgroundWorkDeps = {
  reconcile: (scope: BackgroundWorkScope) => Promise<unknown>;
  loadCoreWorkers: () => Promise<unknown>;
  startEditionWorkers: () => Promise<unknown>;
  report: (err: unknown) => void;
  times: BackgroundWorkTimes;
};

export type BackgroundWork = {
  /** Cancels the waits, and waits for the step that is running. Nothing starts after it returns. */
  stop: () => Promise<void>;
  /** Resolves once the workers have loaded, or when stop() ends the start. Rejects when a worker cannot load. */
  started: Promise<void>;
};

export function startBackgroundWork(deps: BackgroundWorkDeps): BackgroundWork {
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  let wake: (() => void) | undefined;
  let secondPass: ReturnType<typeof setTimeout> | undefined;

  // The step runs to its end, its own error handling included, before stop() returns.
  const track = <T>(step: () => Promise<T>): Promise<T> => {
    const running = step();
    inFlight = running.then(
      () => undefined,
      () => undefined,
    );
    return running;
  };

  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(finish, ms);
      timer.unref();
      function finish(): void {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = finish;
    });

  const passSucceeded = async (scope: BackgroundWorkScope): Promise<boolean> => {
    try {
      await deps.reconcile(scope);
      return true;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[startup] schedule pass "${scope}" failed: ${messageOf(err)}`);
      deps.report(err);
      return false;
    }
  };

  const loadWorkers = async (): Promise<void> => {
    try {
      await deps.loadCoreWorkers();
      if (stopped) return;
      await deps.startEditionWorkers();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[startup] workers did not load: ${messageOf(err)}`);
      deps.report(err);
      throw err;
    }
  };

  // A pass is tried again with growing pauses until it succeeds or stop() is called. Both passes use it.
  const untilItWorks = async (scope: BackgroundWorkScope): Promise<void> => {
    let failures = 0;
    while (!stopped) {
      if (await track(() => passSucceeded(scope))) return;
      failures += 1;
      if (stopped) return;
      const ms = retryPause(failures, deps.times);
      // eslint-disable-next-line no-console
      console.error(`[startup] trying the schedules again in ${ms} ms`);
      await pause(ms);
    }
  };

  const main = async (): Promise<void> => {
    await untilItWorks("all");
    if (stopped) return;

    await track(loadWorkers);
    if (stopped) return;

    secondPass = setTimeout(() => {
      secondPass = undefined;
      if (stopped) return;
      void untilItWorks("google-sheets");
    }, deps.times.secondPassMs);
    secondPass.unref();
  };

  const stop = async (): Promise<void> => {
    stopped = true;
    wake?.();
    if (secondPass !== undefined) clearTimeout(secondPass);
    await inFlight;
  };

  return { stop, started: main() };
}

function retryPause(failures: number, times: BackgroundWorkTimes): number {
  return Math.min(times.firstRetryMs * 2 ** (failures - 1), times.maxRetryMs);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
