/**
 * Time limits that hold on a busy machine (spec 079 T097 fix round 4): a run
 * is compared with another run of the same test, never with a number of
 * milliseconds. Not a test file itself.
 */
import { expect } from "vitest";

function time(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

/** The fastest of a few runs of each, taken in turn, so a slow moment of the machine falls on both. */
export function fastest(runs: ReadonlyArray<() => unknown>, rounds = 3): number[] {
  const best = runs.map(() => Number.POSITIVE_INFINITY);
  for (let round = 0; round < rounds; round++) runs.forEach((run, i) => (best[i] = Math.min(best[i] ?? Number.POSITIVE_INFINITY, time(run))));
  return best;
}

/** The clock and the collector, not the growth: only matters when both runs take a few milliseconds. */
const SLACK_MS = 30;

/** `run` takes at most `times` the time of `reference`, measured in the same moments. */
export function expectWithinTimes(name: string, times: number, run: () => unknown, reference: () => unknown, rounds = 3): void {
  const [ms = 0, base = 0] = fastest([run, reference], rounds);
  expect(ms, `${name}: ${Math.round(ms)} ms, the reference ${Math.round(base)} ms`).toBeLessThanOrEqual(times * base + SLACK_MS);
}

/**
 * The time grows in proportion to the size: twice the size takes at most 3.5
 * times as long (a cost that grows with the square takes 4 times, and more
 * where memory adds to it).
 */
export function expectInProportion<T>(name: string, make: (size: number) => T, run: (input: T) => unknown, size: number, rounds = 3): void {
  const half = make(Math.floor(size / 2));
  const full = make(size);
  expectWithinTimes(`${name}, against half the size`, 3.5, () => run(full), () => run(half), rounds);
}
