/**
 * Spec 079 T060, T061 (Phase 11): a release hands open pages from the old
 * process to the new one. Two registries share one database and one Redis
 * under different process ids, as the old and the new API do while a release
 * overlaps them. Real test database and Redis; time moves through `ManualTime`
 * except where the writer's 5 s wait (R-D8) and the process exit are measured.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { normalizeBlock } from "@axon/page-doc";
import { prisma } from "../../../../__tests__/setup.js";
import { updateBlock } from "../../page-block.service.js";
import { fenceKey } from "../fence.js";
import { LIVE_FENCE_WAIT_MS } from "../server-ops.js";
import {
  FLUSH_PER_DOC_MS,
  FLUSH_TOTAL_MS,
  LiveDocNotHeldError,
  PERSIST_AFTER_MS,
  whenLiveWorkSettled,
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  drainLiveDocs,
  getLiveDoc,
  projectNow,
  setLiveDeps,
  type LiveDeps,
  type LiveDoc,
} from "../registry.js";
import { LIVE_DRAIN_LIMIT_MS, drainWithin } from "../../../../lib/shutdown.js";
import { readPageRowsForLive } from "../page-rows.js";
import { ClientDoc, ManualTime, makeDeps, rowsOf, seedPage, seedWorkspace, testRedis, versionOf } from "./live-test-kit.js";

vi.mock("../../../entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => null) };
});

// The build's read of the rows is wrapped so a test can hold a build in flight.
vi.mock("../page-rows.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../page-rows.js")>();
  return { ...actual, readPageRowsForLive: vi.fn(actual.readPageRowsForLive) };
});
const actualRows = await vi.importActual<typeof import("../page-rows.js")>("../page-rows.js");

const __dirname = dirname(fileURLToPath(import.meta.url));

let redis: Redis;
let time: ManualTime;

beforeEach(() => {
  redis = testRedis();
  time = new ManualTime();
});

afterEach(async () => {
  vi.restoreAllMocks();
  setLiveDeps(null);
  __resetLiveRegistryForTests();
  await redis.quit();
});

async function own(deps: LiveDeps, pageId: string, socketId = "s1"): Promise<LiveDoc> {
  const acquired = await acquireLiveDoc(deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  acquired.live.sockets.add(socketId);
  return acquired.live;
}

const clientOf = (live: LiveDoc): ClientDoc => new ClientDoc(Y.encodeStateAsUpdate(live.ydoc));

describe("T060: two processes, one database, one Redis", () => {
  it("A's shutdown projects its unprojected edit and releases; B, fenced until then, loads A's state with the same epoch and the edit", async () => {
    const { page, user, blockIds } = await seedPage();
    const a = makeDeps(redis, time);
    const b = makeDeps(redis, time);
    const liveA = await own(a.deps, page.id);
    await applyClientUpdate(a.deps, liveA, clientOf(liveA).type(blockIds[0]!, " typed on A"), user.id);
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one"); // not projected yet

    // While A holds the page, a join on B is told to retry.
    expect(await acquireLiveDoc(b.deps, page.id)).toEqual({ fenced: true });

    await drainLiveDocs(a.deps);
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one typed on A");
    expect(await redis.get(fenceKey(page.id))).toBeNull();
    expect(getLiveDoc(page.id)).toBeUndefined();

    const liveB = await own(b.deps, page.id, "s2");
    expect(liveB.epoch).toBe(liveA.epoch);
    expect(liveB.projectedVersion).toBe(await versionOf(page.id));
    expect(clientOf(liveB).fragment.toString()).toContain("one typed on A");
  });

  it("while A drains, a new acquire on A answers fenced; an update that arrives is refused and, sent again to B, is stored", async () => {
    const { page, user, blockIds } = await seedPage();
    const a = makeDeps(redis, time);
    const b = makeDeps(redis, time);
    const liveA = await own(a.deps, page.id);
    const client = clientOf(liveA);
    await applyClientUpdate(a.deps, liveA, client.type(blockIds[0]!, " first"), user.id);

    // The drain's projection is held (then fails), so the drain is still running when the next messages arrive.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hold = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async () => {
      await gate;
      throw new Error("transaction held by the test, then aborted");
    });
    const draining = drainLiveDocs(a.deps);
    while (hold.mock.calls.length === 0) await new Promise((r) => setImmediate(r));

    // A new join on A: fenced. A second page too (nothing new is built by a process that is leaving).
    expect(await acquireLiveDoc(a.deps, page.id)).toEqual({ fenced: true });
    const other = await seedPage(["x"]);
    expect(await acquireLiveDoc(a.deps, other.page.id)).toEqual({ fenced: true });
    expect(await redis.get(fenceKey(other.page.id))).toBeNull();
    // An update arriving now is refused: the client keeps it (the room answers "epoch").
    const late = client.type(blockIds[1]!, " late");
    await expect(applyClientUpdate(a.deps, liveA, late, user.id)).rejects.toBeInstanceOf(LiveDocNotHeldError);

    release();
    await draining;
    // Not projected (the pass failed), but saved: the next process has the edit.
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one");
    expect(await redis.get(fenceKey(page.id))).toBeNull();

    // The client re-joins on B (same epoch, so it sends what was not acknowledged); B stores A's edit when it loads.
    const liveB = await own(b.deps, page.id, "s2");
    expect(liveB.epoch).toBe(liveA.epoch);
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["one first", "two", "three"]);
    await applyClientUpdate(b.deps, liveB, late, user.id);
    await projectNow(b.deps, liveB);
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["one first", "two late", "three"]);
  });

  it("a build in flight when the drain starts leaves no document and no fence behind", async () => {
    const { page } = await seedPage();
    const a = makeDeps(redis, time);
    // The build reads the rows after taking the fence; the drain starts while it does.
    let started: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    let proceed: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    vi.mocked(readPageRowsForLive).mockImplementationOnce(async (client, pageId) => {
      started();
      await gate;
      return actualRows.readPageRowsForLive(client, pageId);
    });
    const acquiring = acquireLiveDoc(a.deps, page.id);
    await reading;
    const draining = drainLiveDocs(a.deps);
    proceed();
    expect(await acquiring).toEqual({ fenced: true });
    await draining;
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(await redis.get(fenceKey(page.id))).toBeNull();
  });

  it(
    "a block-service write on B while A holds the fence waits, then writes rows; A's next projection answers external_write and resets",
    async () => {
      const { page, user, blockIds } = await seedPage();
      const a = makeDeps(redis, time);
      const b = makeDeps(redis, time);
      const liveA = await own(a.deps, page.id);
      const epochBefore = liveA.epoch;
      await applyClientUpdate(a.deps, liveA, clientOf(liveA).type(blockIds[0]!, " unprojected"), user.id);

      // The writer runs on B: B has no live document; A holds the fence and does not release it.
      setLiveDeps(b.deps);
      const started = Date.now();
      const written = await updateBlock(prisma, blockIds[2]!, { content: { text: "written on B" }, updatedById: user.id });
      const waited = Date.now() - started;
      expect(written).toHaveProperty("data");
      expect(waited).toBeGreaterThanOrEqual(LIVE_FENCE_WAIT_MS - 250);
      expect((await rowsOf(page.id))[2]!.plainText).toBe("written on B");

      // A's next pass sees the version moved by another writer: nothing written, the document reset from rows.
      setLiveDeps(a.deps);
      expect(await projectNow(a.deps, liveA)).toEqual({ status: "external_write" });
      expect(liveA.epoch).not.toBe(epochBefore);
      expect(a.emitted.some((e) => e.event === "page:reset" && (e.payload as { reason?: string }).reason === "external")).toBe(true);
      expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["one", "two", "written on B"]);
    },
    LIVE_FENCE_WAIT_MS + 20_000,
  );
});

describe("T061: the drain is bounded", () => {
  it("drainWithin answers timed_out at its limit when the drain never returns, and drained when it does", async () => {
    const lines: string[] = [];
    const log = { error: (_obj: Record<string, unknown>, msg: string) => void lines.push(msg) };
    const started = Date.now();
    expect(await drainWithin(() => new Promise<void>(() => undefined), 300, log)).toBe("timed_out");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(lines.some((l) => l.includes("did not finish"))).toBe(true);
    expect(await drainWithin(async () => undefined, 300, log)).toBe("drained");
    expect(await drainWithin(async () => Promise.reject(new Error("x")), 300, log)).toBe("failed");
    expect(LIVE_DRAIN_LIMIT_MS).toBeGreaterThan(FLUSH_TOTAL_MS);
  });

  it(
    "a process holding a page whose projection never returns still exits on SIGTERM, within the flush bound, its fence left to expire and nothing written later",
    async () => {
      const { page, user, blockIds } = await seedPage();
      const child = startChild(page.id, blockIds[0]!, user.id);
      try {
        await child.ready;
        expect(await redis.get(fenceKey(page.id))).toBe(child.processId);

        // Another transaction holds the page row: the child's projection waits on its lock and never returns
        // while the drain runs (the state save waits on it too).
        const exited = await withPageLocked(page.id, async () => {
          const sentAt = Date.now();
          child.proc.kill("SIGTERM");
          const code = await child.exit;
          const ms = Date.now() - sentAt;
          // The state save was still waiting when the process left: its fence is left to expire, not released
          // (fix round 1, I2), so no other process takes the page while that write could still land.
          const fenceAfterExit = await redis.get(fenceKey(page.id));
          const ttl = await redis.pttl(fenceKey(page.id));
          // The lock is held a little longer, as in the review's probe, then released.
          await new Promise((r) => setTimeout(r, 1_000));
          return { code, ms, fenceAfterExit, ttl };
        });
        process.stderr.write(`[T061] SIGTERM to exit with the page row locked: ${exited.ms} ms\n`);
        expect(exited.code).toBe(0);
        expect(exited.ms).toBeLessThan(LIVE_DRAIN_LIMIT_MS + 5_000);
        expect(exited.ms).toBeGreaterThanOrEqual(FLUSH_PER_DOC_MS - 500);
        expect(exited.fenceAfterExit).toBe(child.processId);
        expect(exited.ttl).toBeGreaterThan(0);
        expect(exited.ttl).toBeLessThanOrEqual(15_000);
        // After the lock is gone, the write that was waiting does not land: nothing was written at all.
        await new Promise((r) => setTimeout(r, 2_000));
        expect(await prisma.pageCollabState.count({ where: { pageId: page.id } })).toBe(0);
        expect((await rowsOf(page.id))[0]!.plainText).toBe("one");
      } finally {
        if (child.proc.exitCode === null) child.proc.kill("SIGKILL");
      }
    },
    90_000,
  );

  it("I2: a state save that waits on the page row is cancelled at the end of the lease and lands nothing later", async () => {
    const { page, user, blockIds } = await seedPage();
    const a = makeDeps(redis, time);
    const live = await own(a.deps, page.id);
    await applyClientUpdate(a.deps, live, clientOf(live).type(blockIds[0]!, " typed"), user.id);
    // 11.5 s of the 12 s lease are used (no renewal ran, the process stalled): 0.5 s are left when the save starts.
    time.jump(11_500);
    const save = time.pending(PERSIST_AFTER_MS)[0];
    if (!save) throw new Error("no state save scheduled");
    const started = Date.now();
    const held = await withPageLocked(page.id, async () => {
      save.fired = true;
      save.run(); // the state save starts; it waits on the page row
      const settled = whenLiveWorkSettled().then(() => Date.now() - started);
      await new Promise((r) => setTimeout(r, 2_500));
      return { settled };
    });
    const ms = await held.settled;
    // The save gave up within the lease, while the row was still locked; the lock is gone now and nothing landed.
    expect(ms).toBeLessThan(2_500);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(await prisma.pageCollabState.count({ where: { pageId: page.id } })).toBe(0);
    expect(a.logLines.some((l) => l.msg.includes("not saved"))).toBe(true);
  });

  it(
    "the same process without the lock exits at once with its edit stored",
    async () => {
      const { page, user, blockIds } = await seedPage();
      const child = startChild(page.id, blockIds[0]!, user.id);
      try {
        await child.ready;
        const sentAt = Date.now();
        child.proc.kill("SIGTERM");
        expect(await child.exit).toBe(0);
        const ms = Date.now() - sentAt;
        process.stderr.write(`[T061] SIGTERM to exit without the lock: ${ms} ms\n`);
        expect(ms).toBeLessThan(FLUSH_PER_DOC_MS);
        expect((await rowsOf(page.id))[0]!.plainText).toBe("one from the child");
        expect(await redis.get(fenceKey(page.id))).toBeNull();
      } finally {
        if (child.proc.exitCode === null) child.proc.kill("SIGKILL");
      }
    },
    60_000,
  );
});

describe("T062: the flush time of 50 open pages", () => {
  it(
    "50 open pages of 126 blocks, each with unprojected typing, are projected, saved and released well within the flush bound",
    async () => {
      const PAGES = 50;
      const BLOCKS = 126; // the largest page in production
      const { user, workspace } = await seedWorkspace("flush");
      const pages: Array<{ id: string; first: string }> = [];
      for (let p = 0; p < PAGES; p++) {
        const page = await prisma.page.create({ data: { workspaceId: workspace.id, title: `Flush ${p}`, ownerId: user.id } });
        const rows = Array.from({ length: BLOCKS }, (_, i) => {
          const text = `page ${p} block ${i} with a sentence of ordinary length to make the rows realistic`;
          return {
            pageId: page.id,
            type: "paragraph",
            content: normalizeBlock({ id: "x", type: "paragraph", content: text, props: {} }).content as object,
            props: {},
            position: i,
            direction: "auto",
            plainText: text,
            createdById: user.id,
          };
        });
        await prisma.pageBlock.createMany({ data: rows });
        const first = await prisma.pageBlock.findFirstOrThrow({ where: { pageId: page.id, position: 0 } });
        pages.push({ id: page.id, first: first.id });
      }
      // Real timers: the drain's per-page and total bounds run on the clock, as in production.
      const a = makeDeps(redis, time, { schedule: undefined, now: Date.now });
      for (const page of pages) {
        const live = await own(a.deps, page.id, `s-${page.id}`);
        await applyClientUpdate(a.deps, live, clientOf(live).type(page.first, " typed"), user.id);
      }
      const started = performance.now();
      await drainLiveDocs(a.deps);
      const ms = Math.round(performance.now() - started);
      process.stderr.write(`[T062] drained ${PAGES} open pages of ${BLOCKS} blocks in ${ms} ms (bound ${FLUSH_TOTAL_MS} ms)\n`);
      for (const page of pages) {
        expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: page.first } })).plainText).toMatch(/ typed$/);
        expect(await redis.get(fenceKey(page.id))).toBeNull();
      }
      expect(a.logLines.filter((l) => l.level === "error")).toEqual([]);
      expect(ms).toBeLessThan(FLUSH_TOTAL_MS);
    },
    180_000,
  );
});

/** Runs `work` while another transaction holds the page row (`FOR UPDATE`), then lets it go. */
async function withPageLocked<T>(pageId: string, work: () => Promise<T>): Promise<T> {
  let out: T | undefined;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Page" WHERE "id" = ${pageId} FOR UPDATE`;
      out = await work();
    },
    { timeout: 80_000, maxWait: 10_000 },
  );
  return out as T;
}

/** The child process of `drain-child.ts`: holds the page live with one unprojected edit, drains on SIGTERM. */
function startChild(pageId: string, blockId: string, userId: string): { proc: ChildProcess; processId: string; ready: Promise<void>; exit: Promise<number | null> } {
  const processId = `child-${Math.random().toString(36).slice(2, 10)}`;
  const proc = spawn(process.execPath, ["--import", "tsx", resolve(__dirname, "drain-child.ts")], {
    cwd: resolve(__dirname, "../../../../.."),
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      DATABASE_URL: process.env["DATABASE_URL"] ?? "",
      REDIS_URL: process.env["REDIS_URL"] ?? "",
      PAGE_ID: pageId,
      BLOCK_ID: blockId,
      USER_ID: userId,
      PROCESS_ID: processId,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  const ready = new Promise<void>((resolveReady, reject) => {
    proc.stdout?.on("data", (d: Buffer) => {
      out += d.toString();
      if (out.includes("ready")) resolveReady();
    });
    proc.on("exit", () => reject(new Error(`child exited before it was ready: ${out}`)));
  });
  let err = "";
  proc.stderr?.on("data", (d: Buffer) => (err += d.toString()));
  const exit = new Promise<number | null>((done) => proc.on("exit", (code) => done(code)));
  void exit.then((code) => {
    if (code !== 0) console.error(`drain child exited ${code}: ${err.slice(-2000)}`);
  });
  return { proc, processId, ready, exit };
}

