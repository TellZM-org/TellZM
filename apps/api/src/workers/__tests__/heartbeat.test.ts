/**
 * Tests for the background-processing liveness worker (spec 078 T113,
 * FR-016). `safeRequest` is mocked — the suite NEVER touches the network
 * (action-safety: nothing leaves the process).
 *
 * Importing the worker module constructs the real BullMQ worker against the
 * test Redis (started by global-setup) and registers the repeatable beat on
 * the `heartbeat` queue — the scheduling side effect is exercised by the
 * import itself.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const safeRequestMock = vi.fn();

vi.mock("../../lib/safe-fetch.js", () => ({
  safeRequest: (...args: unknown[]) => safeRequestMock(...args),
}));

import { CORE_SCHEDULES } from "../../lib/schedules.js";
import { sendHeartbeat, runHeartbeatJob, processHeartbeatJob } from "../heartbeat.worker.js";

const URL = "https://hc-ping.example/heartbeat";

describe("heartbeat worker (T113)", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    safeRequestMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // FR-016: background processing must be covered by external monitoring —
  // with no monitor URL configured the job is a silent skip, not an error
  // (the worker still ticks so the queue proves the loop is alive).
  it("skips without a network call when WORKER_HEARTBEAT_URL is unset", async () => {
    vi.stubEnv("WORKER_HEARTBEAT_URL", "");
    const result = await runHeartbeatJob();
    expect(result).toEqual({ skipped: true, reason: "WORKER_HEARTBEAT_URL not set" });
    expect(safeRequestMock).not.toHaveBeenCalled();
  });

  it("sends a GET through safeRequest when WORKER_HEARTBEAT_URL is set", async () => {
    vi.stubEnv("WORKER_HEARTBEAT_URL", URL);
    safeRequestMock.mockResolvedValue({ ok: true, status: 200, bytes: Buffer.alloc(0), finalUrl: URL });
    const result = await runHeartbeatJob();
    expect(result).toEqual({ skipped: false, ok: true, status: 200 });
    expect(safeRequestMock).toHaveBeenCalledTimes(1);
    const [calledUrl, opts] = safeRequestMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(calledUrl).toBe(URL);
    expect(opts["method"]).toBe("GET");
    expect(opts["timeoutMs"]).toBe(10_000);
  });

  // The beat interval is part of the FR-016 contract: the monitor alerts
  // when two beats are missed, which only works at five minutes.
  it("runs on a five-minute repeat", () => {
    const heartbeat = CORE_SCHEDULES.find((schedule) => schedule.queue === "heartbeat");
    expect(heartbeat?.timing).toEqual({ every: 5 * 60 * 1000 });
  });

  it("treats a 2xx as a delivered beat", async () => {
    safeRequestMock.mockResolvedValue({ ok: true, status: 204, bytes: Buffer.alloc(0), finalUrl: URL });
    const result = await sendHeartbeat(URL);
    expect(result).toEqual({ skipped: false, ok: true, status: 204 });
  });

  it("reports a non-2xx as a failed beat", async () => {
    safeRequestMock.mockResolvedValue({ ok: true, status: 500, bytes: Buffer.alloc(0), finalUrl: URL });
    const result = await sendHeartbeat(URL);
    expect(result).toEqual({ skipped: false, ok: false, reason: "heartbeat endpoint returned 500" });
  });

  it("reports a transport failure as a failed beat", async () => {
    safeRequestMock.mockResolvedValue({ ok: false, reason: "TIMEOUT", message: "The source did not respond in time" });
    const result = await sendHeartbeat(URL);
    expect(result).toEqual({
      skipped: false,
      ok: false,
      reason: "TIMEOUT: The source did not respond in time",
    });
  });

  it("rejects the job when the ping fails so BullMQ surfaces the miss", async () => {
    vi.stubEnv("WORKER_HEARTBEAT_URL", URL);
    safeRequestMock.mockResolvedValue({ ok: false, reason: "NETWORK", message: "Could not reach the source" });
    await expect(processHeartbeatJob()).rejects.toThrow(/Background heartbeat failed/);
  });

  it("resolves the job when the ping succeeds", async () => {
    vi.stubEnv("WORKER_HEARTBEAT_URL", URL);
    safeRequestMock.mockResolvedValue({ ok: true, status: 200, bytes: Buffer.alloc(0), finalUrl: URL });
    await expect(processHeartbeatJob()).resolves.toMatchObject({ skipped: false, ok: true });
  });
});
