import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BackgroundWorkScope, type BackgroundWorkTimes, startBackgroundWork } from "../start-background-work.js";

const MINUTE = 60_000;
const TIMES: BackgroundWorkTimes = { firstRetryMs: 1000, maxRetryMs: 60_000, secondPassMs: 10 * MINUTE };

type Steps = {
  reconcile?: (scope: BackgroundWorkScope) => Promise<unknown>;
  loadCoreWorkers?: () => Promise<unknown>;
  startEditionWorkers?: () => Promise<unknown>;
};

/** Replaced functions that write what happened, in order, to `log`. */
function setUp(steps: Steps = {}, times: BackgroundWorkTimes = TIMES) {
  const log: string[] = [];
  const report = vi.fn((_err: unknown) => undefined);
  const deps = {
    reconcile: vi.fn(async (scope: BackgroundWorkScope) => {
      log.push(`reconcile ${scope}`);
      return steps.reconcile ? steps.reconcile(scope) : undefined;
    }),
    loadCoreWorkers: vi.fn(async () => {
      log.push("core");
      return steps.loadCoreWorkers ? steps.loadCoreWorkers() : undefined;
    }),
    startEditionWorkers: vi.fn(async () => {
      log.push("edition");
      return steps.startEditionWorkers ? steps.startEditionWorkers() : undefined;
    }),
    report,
    times,
  };
  return { deps, log, report, start: () => startBackgroundWork(deps) };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Lets the promise chains that follow a step run to their next wait. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

const sheetsPasses = (log: string[]): number => log.filter((line) => line === "reconcile google-sheets").length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startBackgroundWork: the order at start", () => {
  it("loads no worker before the pass has finished", async () => {
    const pass = deferred();
    const { start, log } = setUp({ reconcile: () => pass.promise });
    const bg = start();
    await settle();
    expect(log).toEqual(["reconcile all"]);

    pass.resolve();
    await bg.started;
    expect(log).toEqual(["reconcile all", "core", "edition"]);
    await bg.stop();
  });

  it("tries a failed pass again with growing pauses, and loads the workers only after a pass succeeds", async () => {
    let attempts = 0;
    const { start, log, report } = setUp({
      reconcile: async () => {
        attempts += 1;
        if (attempts <= 3) throw new Error(`down ${attempts}`);
      },
    });
    const bg = start();
    await settle();
    expect(attempts).toBe(1);

    await tick(999);
    expect(attempts).toBe(1);
    await tick(1);
    expect(attempts).toBe(2);
    await tick(1999);
    expect(attempts).toBe(2);
    await tick(1);
    expect(attempts).toBe(3);
    await tick(3999);
    expect(attempts).toBe(3);
    await tick(1);
    expect(attempts).toBe(4);

    await bg.started;
    expect(report).toHaveBeenCalledTimes(3);
    expect(log).toEqual(["reconcile all", "reconcile all", "reconcile all", "reconcile all", "core", "edition"]);
    await bg.stop();
  });

  it("never waits longer than the longest pause", async () => {
    let attempts = 0;
    const { start } = setUp(
      {
        reconcile: async () => {
          attempts += 1;
          if (attempts <= 4) throw new Error("down");
        },
      },
      { firstRetryMs: 1000, maxRetryMs: 3000, secondPassMs: 10 * MINUTE },
    );
    const bg = start();
    await settle();
    // Pauses: 1 s, 2 s, then 3 s, and 3 s again instead of 4 s.
    await tick(1000);
    await tick(2000);
    await tick(2999);
    expect(attempts).toBe(3);
    await tick(1);
    expect(attempts).toBe(4);
    await tick(2999);
    expect(attempts).toBe(4);
    await tick(1);
    expect(attempts).toBe(5);
    await bg.started;
    await bg.stop();
  });

  it("reports a worker that cannot load, and rejects started without starting the edition workers", async () => {
    const { start, log, report } = setUp({
      loadCoreWorkers: async () => {
        throw new Error("import failed");
      },
    });
    const bg = start();
    await expect(bg.started).rejects.toThrow("import failed");
    expect(log).toEqual(["reconcile all", "core"]);
    expect(report).toHaveBeenCalledTimes(1);
  });
});

describe("startBackgroundWork: the second pass", () => {
  it("runs the Google Sheets pass once, ten minutes after the workers load", async () => {
    const { start, log, report } = setUp();
    const bg = start();
    await bg.started;

    await tick(10 * MINUTE - 1);
    expect(sheetsPasses(log)).toBe(0);
    await tick(1);
    expect(sheetsPasses(log)).toBe(1);
    await tick(60 * MINUTE);
    expect(sheetsPasses(log)).toBe(1);
    expect(report).not.toHaveBeenCalled();
    await bg.stop();
  });

  it("tries a failed Google Sheets pass again with growing pauses, and stops once one succeeds", async () => {
    let sheetsAttempts = 0;
    const { start, log, report } = setUp({
      reconcile: async (scope) => {
        if (scope !== "google-sheets") return;
        sheetsAttempts += 1;
        if (sheetsAttempts <= 2) throw new Error(`sheets down ${sheetsAttempts}`);
      },
    });
    const bg = start();
    await bg.started;

    await tick(10 * MINUTE);
    expect(sheetsPasses(log)).toBe(1);
    await tick(999);
    expect(sheetsPasses(log)).toBe(1);
    await tick(1);
    expect(sheetsPasses(log)).toBe(2);
    await tick(1999);
    expect(sheetsPasses(log)).toBe(2);
    await tick(1);
    expect(sheetsPasses(log)).toBe(3);
    await tick(60 * MINUTE);
    expect(sheetsPasses(log)).toBe(3);
    expect(report).toHaveBeenCalledTimes(2);
    await bg.stop();
  });

  it("stop() during the pause after a failed Google Sheets pass: nothing is tried again", async () => {
    const { start, log } = setUp({
      reconcile: async (scope) => {
        if (scope === "google-sheets") throw new Error("sheets down");
      },
    });
    const bg = start();
    await bg.started;

    await tick(10 * MINUTE);
    expect(sheetsPasses(log)).toBe(1);
    await bg.stop();
    await tick(60 * MINUTE);
    expect(sheetsPasses(log)).toBe(1);
  });
});

describe("startBackgroundWork: stop", () => {
  it("during a pause: cancels the retry, and nothing starts afterwards", async () => {
    const { start, log } = setUp({
      reconcile: async () => {
        throw new Error("down");
      },
    });
    const bg = start();
    await settle();
    await bg.stop();

    await tick(60 * MINUTE);
    expect(log).toEqual(["reconcile all"]);
    await expect(bg.started).resolves.toBeUndefined();
  });

  it("during a pass: waits for the pass, then loads nothing", async () => {
    const pass = deferred();
    const { start, log } = setUp({ reconcile: () => pass.promise });
    const bg = start();
    await settle();

    let stopped = false;
    const stopping = bg.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(stopped).toBe(false);

    pass.resolve();
    await stopping;
    await bg.started;
    expect(log).toEqual(["reconcile all"]);
    await tick(60 * MINUTE);
    expect(log).toEqual(["reconcile all"]);
  });

  it("during a worker load: waits for the load, and never starts the edition workers", async () => {
    const load = deferred();
    const { start, log } = setUp({ loadCoreWorkers: () => load.promise });
    const bg = start();
    await settle();
    expect(log).toEqual(["reconcile all", "core"]);

    const stopping = bg.stop();
    load.resolve();
    await stopping;
    await bg.started;
    expect(log).toEqual(["reconcile all", "core"]);
  });

  it("before the second pass: the second pass does not run", async () => {
    const { start, log } = setUp();
    const bg = start();
    await bg.started;

    await tick(10 * MINUTE - 1);
    await bg.stop();
    await tick(60 * MINUTE);
    expect(sheetsPasses(log)).toBe(0);
  });
});
