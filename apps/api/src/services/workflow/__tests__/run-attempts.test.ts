import { describe, it, expect } from "vitest";
import { RUN_JOB_OPTIONS, isLastRunAttempt } from "../events.js";

// The last attempt of a run job is counted from the job's own attempts (fix round 26a), so a job queued
// with a different number of attempts ends a temporary failure on its own last try.

describe("isLastRunAttempt", () => {
  it("counts from the job's own attempts when it has them", () => {
    expect(isLastRunAttempt(0, 5)).toBe(false);
    expect(isLastRunAttempt(3, 5)).toBe(false);
    expect(isLastRunAttempt(4, 5)).toBe(true);
    expect(isLastRunAttempt(0, 1)).toBe(true);
    expect(isLastRunAttempt(1, 2)).toBe(true);
  });

  it("falls back to the run job's attempts when the job has none", () => {
    expect(RUN_JOB_OPTIONS.attempts).toBe(3);
    expect(isLastRunAttempt(0)).toBe(false);
    expect(isLastRunAttempt(1)).toBe(false);
    expect(isLastRunAttempt(2)).toBe(true);
  });
});
