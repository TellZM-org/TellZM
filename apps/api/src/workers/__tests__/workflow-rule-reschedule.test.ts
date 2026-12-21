import { describe, it, expect, vi } from "vitest";
import { DelayedError } from "bullmq";
import { rescheduleIfBusy, type DelayableJob } from "../workflow-rule.worker.js";
import { LEASE_TTL_MS } from "../../lib/workflow/run-lease.js";

// Delta 06c point 3: a busy run moves its job to delayed instead of dropping it.

function fakeJob(): DelayableJob & { moveToDelayed: ReturnType<typeof vi.fn> } {
  return { moveToDelayed: vi.fn(async () => undefined) };
}

describe("rescheduleIfBusy", () => {
  it("a busy run moves the job past the lease's life, with jitter, and throws DelayedError", async () => {
    const job = fakeJob();
    const before = Date.now();

    await expect(rescheduleIfBusy(job, "tok", { busy: true }, () => 0.5)).rejects.toBeInstanceOf(DelayedError);

    expect(job.moveToDelayed).toHaveBeenCalledTimes(1);
    const [timestamp, token] = job.moveToDelayed.mock.calls[0] as [number, string];
    expect(token).toBe("tok");
    expect(timestamp).toBeGreaterThanOrEqual(before + LEASE_TTL_MS);
    expect(timestamp).toBeLessThanOrEqual(Date.now() + LEASE_TTL_MS + 5000);
  });

  it("the jitter is between 0 and 5000 ms", async () => {
    // A fixed clock: the two calls are a millisecond apart otherwise, which made the difference 5001.
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const low = fakeJob();
    const high = fakeJob();

    await expect(rescheduleIfBusy(low, "tok", { busy: true }, () => 0)).rejects.toBeInstanceOf(DelayedError);
    await expect(rescheduleIfBusy(high, "tok", { busy: true }, () => 0.9999)).rejects.toBeInstanceOf(DelayedError);

    const lowAt = (low.moveToDelayed.mock.calls[0] as [number, string])[0];
    const highAt = (high.moveToDelayed.mock.calls[0] as [number, string])[0];
    expect(highAt - lowAt).toBeGreaterThanOrEqual(4999);
    expect(highAt - lowAt).toBeLessThanOrEqual(5000);
    now.mockRestore();
  });

  it("a finished result is returned and the job is not moved", async () => {
    const job = fakeJob();
    const result = { runId: "r1", status: "SUCCESS" as const, reused: false };

    await expect(rescheduleIfBusy(job, "tok", result)).resolves.toBe(result);

    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });
});
