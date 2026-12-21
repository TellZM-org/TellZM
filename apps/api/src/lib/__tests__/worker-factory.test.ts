/**
 * Tests for lib/worker-factory.ts (spec 078 T104 + T101).
 *
 * Pure module tests — no DB, no Redis, no real workers. `bullmq` is mocked
 * with a fake Worker/Queue pair that records construction arguments and lets
 * tests emit `failed`/`error` events, so the assertions cover the WIRING:
 * shared connection, event reporting, shutdown registration. Each case
 * re-imports the module with a fresh module registry so the module-level
 * registry state never leaks between cases.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Mock } from "vitest";

// ─── bullmq fake ───────────────────────────────────────────────────────────
// Classes record every instance so tests can inspect constructor options,
// emit worker events and verify close() was called by closeAllWorkers.
vi.mock("bullmq", () => {
  class FakeWorker {
    static created: FakeWorker[] = [];
    name: string;
    processor: unknown;
    opts: Record<string, unknown>;
    handlers: Record<string, ((...args: unknown[]) => unknown)[]> = {};
    closeCalls = 0;
    constructor(name: string, processor: unknown, opts: Record<string, unknown>) {
      this.name = name;
      this.processor = processor;
      this.opts = opts;
      FakeWorker.created.push(this);
    }
    on(event: string, fn: (...args: unknown[]) => unknown): this {
      (this.handlers[event] ??= []).push(fn);
      return this;
    }
    emit(event: string, ...args: unknown[]): void {
      for (const fn of this.handlers[event] ?? []) fn(...args);
    }
    async close(): Promise<void> {
      this.closeCalls += 1;
    }
  }
  class FakeQueue {
    static created: FakeQueue[] = [];
    name: string;
    opts: Record<string, unknown>;
    closeCalls = 0;
    constructor(name: string, opts: Record<string, unknown>) {
      this.name = name;
      this.opts = opts;
      FakeQueue.created.push(this);
    }
    async close(): Promise<void> {
      this.closeCalls += 1;
    }
  }
  return { Worker: FakeWorker, Queue: FakeQueue };
});

// The error reporter is mocked so the tests assert the call shape without a
// DSN (the reporter must stay off in tests — no DSN, action-safety rule).
vi.mock("../instrument.js", () => ({
  reportError: vi.fn(),
  initErrorReporter: vi.fn(),
  scrubEvent: (e: unknown) => e,
}));

type Factory = typeof import("../worker-factory.js");
type Queues = typeof import("../queues.js");
type Instrument = typeof import("../instrument.js");
type BullmqMock = typeof import("bullmq") & {
  Worker: { created: { name: string; processor: unknown; opts: Record<string, unknown>; emit: (event: string, ...args: unknown[]) => void; closeCalls: number }[] };
  Queue: { created: { name: string; opts: Record<string, unknown>; closeCalls: number }[] };
};

let factory: Factory;
let queues: Queues;
let bullmq: BullmqMock;
let instrument: Instrument;

beforeEach(async () => {
  vi.resetModules();
  // The mocked instrument module survives resetModules (the mock registry is
  // not reset), so its call counts accumulate across cases — clear per case.
  vi.clearAllMocks();
  factory = await import("../worker-factory.js");
  queues = await import("../queues.js");
  bullmq = (await import("bullmq")) as unknown as BullmqMock;
  instrument = await import("../instrument.js");
  // Only the worker tracking is cleared: queues are created at lib/queues
  // module load, so their registry entries belong to this module graph.
  bullmq.Worker.created.length = 0;
});

function lastWorker(): BullmqMock["Worker"]["created"][number] {
  expect(bullmq.Worker.created.length).toBeGreaterThan(0);
  return bullmq.Worker.created[bullmq.Worker.created.length - 1]!;
}

describe("registerForShutdown / closeAllWorkers", () => {
  // Catches: closeAllWorkers waiting on nothing (empty registry must be a
  // no-op fast path) — index.ts installs it in the shutdown path, so a hang
  // here would hang every SIGTERM.
  it("resolves immediately with no registered shutdown functions", async () => {
    const start = Date.now();
    await expect(factory.closeAllWorkers(1000)).resolves.toBeUndefined();
    expect(Date.now() - start).toBeLessThan(500);
  });

  // Catches: a registration never being invoked on shutdown — workers would
  // be killed mid-job instead of draining.
  it("runs every registered shutdown function exactly once", async () => {
    const calls: string[] = [];
    factory.registerForShutdown(async () => {
      calls.push("a");
    });
    factory.registerForShutdown(async () => {
      calls.push("b");
    });
    factory.registerForShutdown(() => {
      calls.push("c"); // sync functions must be accepted too
    });
    await factory.closeAllWorkers(1000);
    expect(calls.sort()).toEqual(["a", "b", "c"]);
    expect(calls).toHaveLength(3);
  });

  // Catches: one failing worker blocking (or blowing up) the shutdown of the
  // others — a rejected close must not reject the drain and must not skip
  // the remaining registrations.
  it("one rejecting shutdown function does not reject the drain nor skip the others", async () => {
    const calls: string[] = [];
    factory.registerForShutdown(async () => {
      throw new Error("worker close failed");
    });
    factory.registerForShutdown(async () => {
      calls.push("later");
    });
    await expect(factory.closeAllWorkers(1000)).resolves.toBeUndefined();
    expect(calls).toEqual(["later"]);
  });

  // Catches: a worker whose close never settles hanging the whole shutdown
  // forever — closeAllWorkers must give up after timeoutMs and let the
  // process exit (R18: 25-second limit).
  it("gives up after timeoutMs when a shutdown function never settles", async () => {
    factory.registerForShutdown(() => new Promise<void>(() => undefined));
    const start = Date.now();
    await expect(factory.closeAllWorkers(80)).resolves.toBeUndefined();
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(50);
    expect(elapsed).toBeLessThan(5000);
  });

  // Catches: fast workers finishing before the timeout — the drain must
  // resolve as soon as they are done, not always burn the full budget.
  it("resolves early when every shutdown function finishes before timeoutMs", async () => {
    factory.registerForShutdown(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const start = Date.now();
    await expect(factory.closeAllWorkers(30000)).resolves.toBeUndefined();
    expect(Date.now() - start).toBeLessThan(10000);
  });
});

// Emit a worker event through the real bullmq Worker type (the declared
// `emit` overloads demand the full listener argument list; the fake accepts
// whatever the test hands it).
function emitWorkerEvent(worker: unknown, event: string, ...args: unknown[]): void {
  (worker as { emit: (event: string, ...args: unknown[]) => void }).emit(event, ...args);
}

describe("createWorker (T101)", () => {
  // Catches: a worker being built with its own Redis config (the pre-T102
  // state) — every worker must ride the ONE shared connection object.
  it("builds the worker with the shared connection from lib/queues", () => {
    const processor = async () => 1;
    factory.createWorker("emails", processor);
    const worker = lastWorker();
    expect(worker.name).toBe("emails");
    expect(worker.processor).toBe(processor);
    expect(worker.opts["connection"]).toBe(queues.redisConnection);
  });

  it("uses the same shared connection object for every worker", () => {
    factory.createWorker("emails", async () => 1);
    factory.createWorker("billing-events", async () => 1);
    const [a, b] = bullmq.Worker.created.slice(-2) as unknown as [
      { opts: Record<string, unknown> },
      { opts: Record<string, unknown> },
    ];
    expect(a.opts["connection"]).toBe(b.opts["connection"]);
  });

  // Catches: caller options (concurrency, removeOnComplete, limiter, …) being
  // dropped in the move — behaviour would silently change.
  it("passes caller options through to the Worker", () => {
    factory.createWorker("emails", async () => 1, {
      concurrency: 3,
      limiter: { max: 10, duration: 1000 },
    });
    const worker = lastWorker();
    expect(worker.opts["concurrency"]).toBe(3);
    expect(worker.opts["limiter"]).toEqual({ max: 10, duration: 1000 });
    // …and the connection still cannot be overridden through options.
    expect(worker.opts["connection"]).toBe(queues.redisConnection);
  });

  // Catches: a failed job never reaching the error reporter — the whole
  // point of R17. The report must carry job name, id and attempt.
  it("reports a failed event with job name, id and attempt", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const worker = factory.createWorker("emails", async () => 1);
    const err = new Error("send failed");
    emitWorkerEvent(worker, "failed", { name: "task_assigned", id: "42", attemptsMade: 2 }, err);
    expect(instrument.reportError as Mock).toHaveBeenCalledTimes(1);
    const context = (instrument.reportError as Mock).mock.calls[0]?.[1] as {
      tags: Record<string, string>;
      extra: Record<string, unknown>;
    };
    expect(context.tags["job"]).toBe("task_assigned");
    expect(context.tags["jobId"]).toBe("42");
    expect(context.tags["worker"]).toBe("emails");
    expect(context.extra["attempt"]).toBe(2);
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  // Catches: the attempt defaulting wrong — BullMQ passes the job as
  // undefined for some failure paths (job never started).
  it("reports a failed event with defaults when the job is undefined", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const worker = factory.createWorker("emails", async () => 1);
    emitWorkerEvent(worker, "failed", undefined, new Error("worker died"));
    const context = (instrument.reportError as Mock).mock.calls[0]?.[1] as {
      tags: Record<string, string>;
      extra: Record<string, unknown>;
    };
    expect(context.tags["jobId"]).toBe("unknown");
    expect(context.extra["attempt"]).toBe(0);
    consoleSpy.mockRestore();
  });

  // Catches: worker-level errors (stalled jobs, connection trouble) being
  // swallowed — BullMQ emits `error` with NO job object.
  it("reports an error event through the error reporter", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const worker = factory.createWorker("page-export", async () => 1);
    emitWorkerEvent(worker, "error", new Error("redis stalled"));
    expect(instrument.reportError as Mock).toHaveBeenCalledTimes(1);
    const [capturedErr, context] = (instrument.reportError as Mock).mock.calls[0] as [
      Error,
      { tags: Record<string, string> },
    ];
    expect(capturedErr.message).toBe("redis stalled");
    expect(context.tags["worker"]).toBe("page-export");
    consoleSpy.mockRestore();
  });

  // Catches: the worker close never reaching the shutdown registry —
  // closeAllWorkers would drain nothing and SIGTERM would kill jobs mid-run.
  it("registers the worker close for closeAllWorkers", async () => {
    factory.createWorker("emails", async () => 1);
    const worker = lastWorker();
    expect(worker.closeCalls).toBe(0);
    await factory.closeAllWorkers(1000);
    expect(worker.closeCalls).toBe(1);
  });

  // Catches: the worker drain closing a queue. Queues must stay open until
  // the server has closed (index.ts runs closeAllQueues after fastify.close),
  // so a request answered during the drain can still enqueue its job.
  it("does not close the worker's queue during the worker drain", async () => {
    factory.createWorker("emails", async () => 1);
    const emailsQueue = queues.emailsQueue as unknown as { closeCalls: number };
    await factory.closeAllWorkers(1000);
    expect(lastWorker().closeCalls).toBe(1);
    expect(emailsQueue.closeCalls).toBe(0);
  });

  it("returns the worker so callers can attach further listeners", () => {
    const worker = factory.createWorker("emails", async () => 1);
    expect(worker.on).toBeTypeOf("function");
  });
});
