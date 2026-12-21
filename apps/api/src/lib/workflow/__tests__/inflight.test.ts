/**
 * Workflow run slots (spec 080, T094, FR-036). Runs against the test Redis that global setup
 * provides through REDIS_URL. There is no fallback to localhost: that Redis belongs to another
 * product. Every test uses fresh workspace and company ids, so its keys do not meet another test's.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { Redis } from "ioredis";
import { DelayedError } from "bullmq";
import type { DelayableJob } from "../../../workers/workflow-rule.worker.js";
import { LEASE_TTL_MS } from "../run-lease.js";
import {
  acquireSlot,
  runWithSlot,
  cachedCompanyLookup,
  workspaceSlotKey,
  companySlotKey,
  WORKSPACE_CAP,
  COMPANY_CAP,
  INFLIGHT_TTL_SECONDS,
  INFLIGHT_TTL_MS,
  SLOT_KEY_SLACK_MS,
  type SlotIds,
  type SlotResult,
} from "../inflight.js";

let redis: Redis;

beforeAll(() => {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL must be set for the workflow in-flight test");
  redis = new Redis(url, { maxRetriesPerRequest: null, lazyConnect: false });
});

afterAll(async () => {
  await redis.quit();
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** Fresh ids for one test, so its counters are its own. */
function freshIds(companyId: string | null = `co_${sfx()}`): SlotIds {
  return { workspaceId: `ws_${sfx()}`, companyId };
}

/** The company id of ids made by freshIds() with a company. Fails the test if there is none. */
function companyOf(ids: SlotIds): string {
  if (ids.companyId === null) throw new Error("this test needs a workspace with a company");
  return ids.companyId;
}

type MoveCall = { timestamp: number; token: string | undefined };

/** A stand-in for a BullMQ job that records each delay it is moved to. */
function fakeJob(): DelayableJob & { calls: MoveCall[] } {
  const calls: MoveCall[] = [];
  return {
    calls,
    moveToDelayed: async (timestamp, token) => {
      calls.push({ timestamp, token });
    },
  };
}

describe("acquireSlot caps", () => {
  it("holds the workspace cap under concurrent acquires", async () => {
    const ids = freshIds();
    const results = await Promise.all(Array.from({ length: 10 }, () => acquireSlot(redis, ids)));
    const acquired = results.filter((r) => r.acquired);
    expect(acquired).toHaveLength(WORKSPACE_CAP);
    expect(WORKSPACE_CAP).toBe(4);
  });

  it("holds the company ceiling across sibling workspaces", async () => {
    const companyId = `co_${sfx()}`;
    const workspaces = [freshIds(companyId), freshIds(companyId), freshIds(companyId)];
    // Each workspace asks for its own cap; the company only has room for COMPANY_CAP in all.
    const attempts = workspaces.flatMap((ids) => Array.from({ length: WORKSPACE_CAP }, () => acquireSlot(redis, ids)));
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r.acquired)).toHaveLength(COMPANY_CAP);
    expect(COMPANY_CAP).toBe(8);
    expect(await redis.zcard(companySlotKey(companyId))).toBe(COMPANY_CAP);
  });

  it("changes nothing when refused: a full company leaves the workspace set alone", async () => {
    const companyId = `co_${sfx()}`;
    const full = [freshIds(companyId), freshIds(companyId)];
    for (const ids of full) {
      await Promise.all(Array.from({ length: WORKSPACE_CAP }, () => acquireSlot(redis, ids)));
    }
    const blocked = freshIds(companyId);
    const refused = await acquireSlot(redis, blocked);
    expect(refused.acquired).toBe(false);
    expect(await redis.zcard(workspaceSlotKey(blocked.workspaceId))).toBe(0);
  });

  it("frees a slot on release", async () => {
    const ids = freshIds();
    const held: SlotResult[] = [];
    for (let i = 0; i < WORKSPACE_CAP; i++) held.push(await acquireSlot(redis, ids));
    expect(await acquireSlot(redis, ids)).toEqual({ acquired: false });

    const first = held[0];
    if (!first?.acquired) throw new Error("expected the first slot to be acquired");
    await first.release();

    expect((await acquireSlot(redis, ids)).acquired).toBe(true);
  });

  it("decrements once when release is called twice", async () => {
    const ids = freshIds();
    const a = await acquireSlot(redis, ids);
    const b = await acquireSlot(redis, ids);
    if (!a.acquired || !b.acquired) throw new Error("expected two slots");

    await a.release();
    await a.release();

    expect(await redis.zcard(workspaceSlotKey(ids.workspaceId))).toBe(1);
    expect(await redis.zcard(companySlotKey(companyOf(ids)))).toBe(1);
  });

  it("releases quietly when the keys have gone, and does not recreate them", async () => {
    const ids = freshIds();
    const slot = await acquireSlot(redis, ids);
    if (!slot.acquired) throw new Error("expected a slot");
    await redis.del(workspaceSlotKey(ids.workspaceId), companySlotKey(companyOf(ids)));

    await slot.release();

    expect(await redis.exists(workspaceSlotKey(ids.workspaceId))).toBe(0);
    expect(await redis.exists(companySlotKey(companyOf(ids)))).toBe(0);
  });

  it("sets a key expiry just past the slot's life, at least 15 minutes and twice the run lease", async () => {
    const ids = freshIds();
    await acquireSlot(redis, ids);
    const wsTtl = await redis.pttl(workspaceSlotKey(ids.workspaceId));
    const coTtl = await redis.pttl(companySlotKey(companyOf(ids)));
    expect(wsTtl).toBeGreaterThan(INFLIGHT_TTL_MS);
    expect(wsTtl).toBeLessThanOrEqual(INFLIGHT_TTL_MS + SLOT_KEY_SLACK_MS);
    expect(coTtl).toBeGreaterThan(INFLIGHT_TTL_MS);
    expect(coTtl).toBeLessThanOrEqual(INFLIGHT_TTL_MS + SLOT_KEY_SLACK_MS);
    expect(INFLIGHT_TTL_SECONDS).toBeGreaterThanOrEqual(15 * 60);
    expect(INFLIGHT_TTL_SECONDS).toBeGreaterThanOrEqual((2 * LEASE_TTL_MS) / 1000);
  });

  describe("a holder that never releases (fix round 26a)", () => {
    let clock = 0;
    beforeEach(() => {
      clock = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => clock);
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("stops counting when its slot expires, while the others keep acquiring", async () => {
      const ids = freshIds();
      // Three holders take their slots and never release them: their processes "died".
      for (let i = 0; i < WORKSPACE_CAP - 1; i++) expect((await acquireSlot(redis, ids)).acquired).toBe(true);
      // One holder took its slot a little later, and is still live when the others expire.
      clock += 60_000;
      expect((await acquireSlot(redis, ids)).acquired).toBe(true);
      expect((await acquireSlot(redis, ids)).acquired).toBe(false);

      // Just before the first three expire, the workspace is still full.
      clock = clock - 60_000 + INFLIGHT_TTL_MS - 1;
      expect((await acquireSlot(redis, ids)).acquired).toBe(false);

      // Once the first three have expired, only the live holder counts: three more can take a slot.
      clock += 2;
      const fresh = [];
      for (let i = 0; i < WORKSPACE_CAP - 1; i++) fresh.push(await acquireSlot(redis, ids));
      expect(fresh.every((slot) => slot.acquired)).toBe(true);
      expect((await acquireSlot(redis, ids)).acquired).toBe(false);
    });

    it("a company's leaked slots expire too, so a sibling workspace is not held back", async () => {
      const companyId = `co_${sfx()}`;
      const leaker = freshIds(companyId);
      for (let i = 0; i < COMPANY_CAP; i++) {
        // Eight leaked slots spread over two workspaces of the company.
        expect((await acquireSlot(redis, i % 2 === 0 ? leaker : freshIds(companyId))).acquired).toBe(true);
      }
      const sibling = freshIds(companyId);
      expect((await acquireSlot(redis, sibling)).acquired).toBe(false);

      clock += INFLIGHT_TTL_MS + 1;
      expect((await acquireSlot(redis, sibling)).acquired).toBe(true);
    });

    it("a release after the slot expired changes nothing", async () => {
      const ids = freshIds();
      const slot = await acquireSlot(redis, ids);
      if (!slot.acquired) throw new Error("expected a slot");
      clock += INFLIGHT_TTL_MS + 1;
      // Another run takes the place after the expiry.
      expect((await acquireSlot(redis, ids)).acquired).toBe(true);

      await slot.release();

      expect(await redis.zcard(workspaceSlotKey(ids.workspaceId))).toBe(1);
    });
  });

  it("uses only the workspace cap for a workspace with no company", async () => {
    const ids = freshIds(null);
    const results = await Promise.all(Array.from({ length: 6 }, () => acquireSlot(redis, ids)));
    expect(results.filter((r) => r.acquired)).toHaveLength(WORKSPACE_CAP);
    expect(await redis.exists("wf:inflight:co:none")).toBe(0);
  });

  it("gives a second workspace of the same company its slot while another holds four (FR-036)", async () => {
    const companyId = `co_${sfx()}`;
    const a1 = freshIds(companyId);
    const a2 = freshIds(companyId);
    const b = freshIds(`co_${sfx()}`);
    for (let i = 0; i < WORKSPACE_CAP; i++) {
      expect((await acquireSlot(redis, a1)).acquired).toBe(true);
    }
    expect((await acquireSlot(redis, a1)).acquired).toBe(false);
    expect((await acquireSlot(redis, a2)).acquired).toBe(true);
    expect((await acquireSlot(redis, b)).acquired).toBe(true);
  });
});

describe("runWithSlot", () => {
  it("returns the result of fn and releases the slot", async () => {
    const ids = freshIds();
    const result = await runWithSlot(redis, fakeJob(), "tok", ids, async () => 42);
    expect(result).toBe(42);
    expect(await redis.zcard(workspaceSlotKey(ids.workspaceId))).toBe(0);
  });

  it("releases the slot when fn throws", async () => {
    const ids = freshIds();
    await expect(
      runWithSlot(redis, fakeJob(), "tok", ids, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await redis.zcard(workspaceSlotKey(ids.workspaceId))).toBe(0);
  });

  it("moves an over-cap job to delayed with 2 to 5 seconds of jitter and throws DelayedError", async () => {
    const ids = freshIds();
    for (let i = 0; i < WORKSPACE_CAP; i++) await acquireSlot(redis, ids);
    const job = fakeJob();
    const fn = vi.fn(async () => "ran");

    const before = Date.now();
    await expect(runWithSlot(redis, job, "tok", ids, fn, () => 0)).rejects.toBeInstanceOf(DelayedError);
    // random() = 0 is the earliest delay: exactly 2 seconds.
    expect(job.calls).toHaveLength(1);
    expect(job.calls[0]?.token).toBe("tok");
    expect(job.calls[0]?.timestamp).toBeGreaterThanOrEqual(before + 2_000);
    expect(job.calls[0]?.timestamp).toBeLessThanOrEqual(before + 2_000 + 50);

    expect(fn).not.toHaveBeenCalled();
    expect(await redis.zcard(workspaceSlotKey(ids.workspaceId))).toBe(WORKSPACE_CAP);
  });

  it("caps the jitter at 5 seconds", async () => {
    const ids = freshIds();
    for (let i = 0; i < WORKSPACE_CAP; i++) await acquireSlot(redis, ids);
    const job = fakeJob();

    const before = Date.now();
    await expect(
      runWithSlot(redis, job, undefined, ids, async () => "ran", () => 0.9999),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(job.calls).toHaveLength(1);
    expect(job.calls[0]?.timestamp).toBeGreaterThanOrEqual(before + 5_000);
    expect(job.calls[0]?.timestamp).toBeLessThanOrEqual(before + 5_000 + 50);
  });
});

describe("cachedCompanyLookup", () => {
  it("asks the database once while the entry is fresh, then again after the TTL", async () => {
    let clock = 1_000;
    const load = vi.fn(async (_workspaceId: string) => "co_cached");
    const lookup = cachedCompanyLookup(load, 60_000, 5_000, () => clock);

    expect(await lookup("ws_1")).toBe("co_cached");
    expect(await lookup("ws_1")).toBe("co_cached");
    expect(load).toHaveBeenCalledTimes(1);

    clock += 60_001;
    await lookup("ws_1");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
