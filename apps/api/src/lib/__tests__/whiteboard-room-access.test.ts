/**
 * Review round 1 (hotfix, live board access): a lookup that never settles
 * must not stall a socket's board queue — it fails after the timeout, is not
 * cached, and the next call tries again.
 */
import { describe, it, expect } from "vitest";
import type { WhiteboardAccessLevel } from "@axon/shared-types";
import { createWhiteboardRoomAccessCache } from "../whiteboard-room-access.js";

const within = <T>(p: Promise<T>, ms: number): Promise<{ settled: "resolved"; value: T } | { settled: "rejected" } | { settled: "pending" }> =>
  Promise.race([
    p.then((value) => ({ settled: "resolved" as const, value }), () => ({ settled: "rejected" as const })),
    new Promise<{ settled: "pending" }>((r) => setTimeout(() => r({ settled: "pending" }), ms)),
  ]);

describe("createWhiteboardRoomAccessCache", () => {
  it("fails a lookup that never settles after the timeout, and retries once the failure lapses", async () => {
    let t = 0;
    let calls = 0;
    const cache = createWhiteboardRoomAccessCache(
      (): Promise<WhiteboardAccessLevel> => {
        calls++;
        return calls === 1 ? new Promise<WhiteboardAccessLevel>(() => {}) : Promise.resolve("EDIT");
      },
      { lookupTimeoutMs: 50, failureTtlMs: 2_000, now: () => t },
    );
    expect((await within(cache.get("wb1"), 1000)).settled).toBe("rejected");
    t = 2_001;
    const second = await within(cache.get("wb1"), 1000);
    expect(second).toEqual({ settled: "resolved", value: "EDIT" });
    expect(calls).toBe(2);
  });

  it("remembers a failed lookup for a short while: calls in that window fail at once, without a lookup", async () => {
    // Review round 2: during a stall each queued event must not wait the full
    // timeout again.
    let t = 0;
    let calls = 0;
    const cache = createWhiteboardRoomAccessCache(
      (): Promise<WhiteboardAccessLevel> => {
        calls++;
        return new Promise<WhiteboardAccessLevel>(() => {});
      },
      { lookupTimeoutMs: 50, failureTtlMs: 2_000, now: () => t },
    );
    expect((await within(cache.get("wb1"), 1000)).settled).toBe("rejected");
    t = 1_000;
    expect((await within(cache.get("wb1"), 20)).settled).toBe("rejected");
    expect((await within(cache.get("wb1", { fresh: true }), 20)).settled).toBe("rejected");
    expect(calls).toBe(1);
    t = 2_001;
    expect((await within(cache.get("wb1"), 1000)).settled).toBe("rejected");
    expect(calls).toBe(2);
  });

  it("caches a level for the TTL and re-resolves after it", async () => {
    let t = 0;
    let calls = 0;
    const cache = createWhiteboardRoomAccessCache(
      async (): Promise<WhiteboardAccessLevel> => {
        calls++;
        return "VIEW";
      },
      { ttlMs: 100, now: () => t },
    );
    await cache.get("wb1");
    t = 50;
    await cache.get("wb1");
    expect(calls).toBe(1);
    t = 150;
    await cache.get("wb1");
    expect(calls).toBe(2);
    await cache.get("wb1", { fresh: true });
    expect(calls).toBe(3);
  });
});
