/**
 * Tests for the in-process DebounceTable.
 *
 * Debounce is pure timer logic — no Prisma, no I/O. We use vitest's fake
 * timers to advance time deterministically.
 *
 * Semantics under test:
 *   - First touch schedules a flush after `quietMs`.
 *   - A subsequent same-author touch resets the quiet timer.
 *   - The `ceilingMs` cap fires even under continuous activity.
 *   - An author change flushes the previous author's pending snapshot
 *     immediately, then re-keys to the new author.
 *   - `clear()` cancels a pending flush without firing it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DebounceTable, type DebounceTouch } from "../debounce.js";

describe("DebounceTable", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    // Restore real timers so the global afterAll (prisma.$disconnect)
    // doesn't run with fake timers still installed — Prisma's shutdown
    // uses real setTimeout and would hang under fake-timer interception.
    vi.useRealTimers();
  });

  it("first touch schedules a flush after quietMs", async () => {
    const flushes: DebounceTouch[] = [];
    const table = new DebounceTable({
      quietMs: 30_000,
      ceilingMs: 300_000,
      flush: async (entry) => {
        flushes.push(entry);
      },
    });
    table.touch({ key: "PAGE:p1", authorId: "u1", source: "USER" });
    expect(flushes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(flushes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(flushes).toHaveLength(1);
    expect(flushes[0]).toMatchObject({
      key: "PAGE:p1",
      authorId: "u1",
      source: "USER",
    });
  });

  it("subsequent same-author touch resets the quiet timer", async () => {
    const flushes: DebounceTouch[] = [];
    const table = new DebounceTable({
      quietMs: 1000,
      ceilingMs: 60_000,
      flush: async (e) => {
        flushes.push(e);
      },
    });
    table.touch({ key: "PAGE:p1", authorId: "u1", source: "USER" });
    await vi.advanceTimersByTimeAsync(500);
    table.touch({ key: "PAGE:p1", authorId: "u1", source: "USER" });
    await vi.advanceTimersByTimeAsync(999);
    expect(flushes).toHaveLength(0); // would have fired without the reset
    await vi.advanceTimersByTimeAsync(2);
    expect(flushes).toHaveLength(1);
  });

  it("ceiling fires under continuous activity", async () => {
    const flushes: DebounceTouch[] = [];
    const table = new DebounceTable({
      quietMs: 1000,
      ceilingMs: 5000,
      flush: async (e) => {
        flushes.push(e);
      },
    });
    // 6 × 900ms touches → 5400ms total elapsed, ceiling at 5000ms
    for (let i = 0; i < 6; i++) {
      table.touch({ key: "PAGE:p1", authorId: "u1", source: "USER" });
      await vi.advanceTimersByTimeAsync(900);
    }
    expect(flushes).toHaveLength(1);
  });

  it("author change flushes previous author and re-keys", async () => {
    const flushes: DebounceTouch[] = [];
    const table = new DebounceTable({
      quietMs: 1000,
      ceilingMs: 60_000,
      flush: async (e) => {
        flushes.push(e);
      },
    });
    table.touch({ key: "PAGE:p1", authorId: "u1", source: "USER" });
    table.touch({ key: "PAGE:p1", authorId: "u2", source: "USER" });
    // Let any queued microtasks settle without advancing real time.
    await vi.advanceTimersByTimeAsync(0);
    expect(flushes).toHaveLength(1);
    expect(flushes[0]?.authorId).toBe("u1");
    // The new entry for u2 still has a pending flush
    await vi.advanceTimersByTimeAsync(1001);
    expect(flushes).toHaveLength(2);
    expect(flushes[1]?.authorId).toBe("u2");
  });

  it("clear() cancels a pending flush without firing it", async () => {
    const flushes: DebounceTouch[] = [];
    const table = new DebounceTable({
      quietMs: 1000,
      ceilingMs: 60_000,
      flush: async (e) => {
        flushes.push(e);
      },
    });
    table.touch({ key: "PAGE:p1", authorId: "u1", source: "USER" });
    table.clear("PAGE:p1");
    await vi.advanceTimersByTimeAsync(2000);
    expect(flushes).toHaveLength(0);
  });
});
