/**
 * Spec 079, fix round 2 of phases 10-11, R1: a reset that replaces a live
 * document with the rows keeps what the document held and no row did as a
 * version of the page first, and tells the room where it went. Real test
 * database and Redis.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { normalizeBlock, yDocToDoc } from "@axon/page-doc";
import { prisma } from "../../../../__tests__/setup.js";
import { recordSnapshotPayload } from "../../../entity-snapshot/entity-snapshot.service.js";
import { KEPT_VERSION_LABEL } from "../kept-changes.js";
import { Prisma } from "@prisma/client";
import { fenceKey } from "../fence.js";
import { unprojectedKey } from "../unprojected-mark.js";
import {
  DROP_AFTER_MS,
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  applyServerOps,
  drainLiveDocs,
  dropIdleLiveDoc,
  durabilityOf,
  getLiveDoc,
  leaveLiveDoc,
  projectNow,
  whenLiveWorkSettled,
  type LiveDeps,
  type LiveDoc,
} from "../registry.js";
import { ClientDoc, ManualTime, browserId, makeDeps, rowsOf, seedPage, testRedis, versionOf } from "./live-test-kit.js";

// The debounced snapshots of ordinary writes are not what these tests look at; the kept version is written directly
// (through the real writer, wrapped so a test can act between the author's existence check and the insert).
vi.mock("../../../entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => null), recordSnapshotPayload: vi.fn(actual.recordSnapshotPayload) };
});

let redis: Redis;
let time: ManualTime;

beforeEach(() => {
  redis = testRedis();
  time = new ManualTime();
});

afterEach(async () => {
  vi.restoreAllMocks();
  __resetLiveRegistryForTests();
  await redis.quit();
});

async function own(deps: LiveDeps, pageId: string): Promise<LiveDoc> {
  const acquired = await acquireLiveDoc(deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  acquired.live.sockets.add("s1");
  return acquired.live;
}

const clientOf = (live: LiveDoc): ClientDoc => new ClientDoc(Y.encodeStateAsUpdate(live.ydoc));

/** Another writer changes a row and bumps the version (a second process after its 5 s fence wait, R-D8). */
async function externalWrite(pageId: string, blockId: string, text: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.page.update({ where: { id: pageId }, data: { contentVersion: { increment: 1 } } });
    await tx.pageBlock.update({
      where: { id: blockId },
      data: { plainText: text, content: normalizeBlock({ id: "x", type: "paragraph", content: text, props: {} }).content as object },
    });
  });
}

async function keptVersions(pageId: string) {
  return prisma.entitySnapshot.findMany({ where: { entityType: "PAGE", entityId: pageId, label: KEPT_VERSION_LABEL }, orderBy: { sequence: "asc" } });
}

const resets = (kit: ReturnType<typeof makeDeps>) => kit.emitted.filter((e) => e.event === "page:reset").map((e) => e.payload);

describe("R1: a reset keeps what no row holds", () => {
  it("the review's probe, on real timers: text that read Saved, then another writer: kept as a version, the reset says so", async () => {
    const { page, user, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time, { schedule: undefined, now: Date.now });
    const live = await own(kit.deps, page.id);
    const n = await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, " SAVED-TEXT"), user.id);
    // "Saved": a committed state write holds it (about 1 s), before any projection (2 s).
    const deadline = Date.now() + 5_000;
    while ((durabilityOf(live)?.saved ?? 0) < n && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(durabilityOf(live)?.saved).toBeGreaterThanOrEqual(n);
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one");
    await externalWrite(page.id, blockIds[1]!, "two (edited elsewhere)");
    await new Promise((r) => setTimeout(r, 3_500)); // the projection runs, meets the version, resets
    await whenLiveWorkSettled();

    expect(resets(kit)).toEqual([expect.objectContaining({ pageId: page.id, reason: "external", dropped: "version" })]);
    const versions = await keptVersions(page.id);
    expect(versions).toHaveLength(1);
    expect(JSON.stringify(versions[0]!.snapshot)).toContain("one SAVED-TEXT");
    expect(versions[0]!.source).toBe("SYSTEM");
    // The rows are the other writer's; the text is not in them, it is in the version.
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["one", "two (edited elsewhere)"]);
    // Logged without the text.
    const logged = kit.logLines.filter((l) => l.msg.includes("kept as a page version"));
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0]!.obj)).not.toContain("SAVED-TEXT");
  }, 20_000);

  it("nothing unprojected (the ordinary external write to an idle open page): no version, no dropped", async () => {
    const { page, user, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, " stored"), user.id);
    expect(await projectNow(kit.deps, live)).toMatchObject({ status: "ok" });
    await externalWrite(page.id, blockIds[1]!, "theirs");
    expect(await projectNow(kit.deps, live)).toEqual({ status: "external_write" });
    expect(resets(kit)).toEqual([{ pageId: page.id, epoch: live.epoch, reason: "external" }]);
    expect(await keptVersions(page.id)).toHaveLength(0);
  });

  it("the unstorable branch: what can be stored is kept, the node that cannot is left out and counted (partial)", async () => {
    const { page, user, blockIds } = await seedPage(["one"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    const client = clientOf(live);
    await applyClientUpdate(kit.deps, live, client.type(blockIds[0]!, " kept"), user.id);
    await applyClientUpdate(
      kit.deps,
      live,
      client.capture(() => {
        const bogus = new Y.XmlElement("bogusNode");
        bogus.setAttribute("blockId", browserId());
        client.fragment.insert(1, [bogus]);
      }),
      user.id,
    );
    expect(await projectNow(kit.deps, live)).toEqual({ status: "external_write" });
    expect(resets(kit)).toEqual([expect.objectContaining({ reason: "external", dropped: "partial" })]);
    const versions = await keptVersions(page.id);
    expect(versions).toHaveLength(1);
    expect(JSON.stringify(versions[0]!.snapshot)).toContain("one kept");
    expect(kit.logLines.some((l) => l.msg.includes("kept as a page version") && l.obj["skipped"] === 1)).toBe(true);
  });

  it("a version that cannot be written: no reset yet, the saved state is not replaced; the next pass keeps it and resets", async () => {
    const { page, user, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, " precious"), user.id);
    await time.advance(1_000); // the state save
    const savedBefore = await prisma.pageCollabState.findUniqueOrThrow({ where: { pageId: page.id } });
    expect(Buffer.from(savedBefore.state).includes(Buffer.from("precious"))).toBe(true);
    await externalWrite(page.id, blockIds[1]!, "theirs");

    const failing = vi.spyOn(prisma.entitySnapshot, "create").mockRejectedValueOnce(new Error("database down"));
    const epoch = live.epoch;
    await projectNow(kit.deps, live);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(live.epoch).toBe(epoch); // not reset
    expect(resets(kit)).toEqual([]);
    const savedNow = await prisma.pageCollabState.findUniqueOrThrow({ where: { pageId: page.id } });
    expect(Buffer.from(savedNow.state).includes(Buffer.from("precious"))).toBe(true);
    expect(kit.logLines.some((l) => l.msg.includes("deferred"))).toBe(true);

    await projectNow(kit.deps, live);
    expect(resets(kit)).toEqual([expect.objectContaining({ dropped: "version" })]);
    expect(JSON.stringify((await keptVersions(page.id))[0]!.snapshot)).toContain("one precious");
  });
});

// ─── Fix round 3: a reset owed is never let go; failures that will not pass ──

async function stateHolds(pageId: string, text: string): Promise<boolean> {
  const state = await prisma.pageCollabState.findUnique({ where: { pageId } });
  return state !== null && Buffer.from(state.state).includes(Buffer.from(text));
}

/** Typing saved in the live state and not projected; then another writer moves the rows. */
async function owedSetup(text: string) {
  const { page, user, blockIds } = await seedPage(["one", "two"]);
  const kit = makeDeps(redis, time);
  const live = await own(kit.deps, page.id);
  await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, text), user.id);
  await time.advance(1_000); // the state save (marked unprojected)
  expect(await stateHolds(page.id, text.trim())).toBe(true);
  await externalWrite(page.id, blockIds[1]!, "theirs");
  return { page, user, blockIds, kit, live };
}

describe("R2: a reset that is owed", () => {
  it("the probe: the idle drop does not let the document go; reopened, the text is kept as a version once the database answers", async () => {
    const { page, kit, live } = await owedSetup(" OWED-TEXT");
    const failing = vi.spyOn(prisma.entitySnapshot, "create").mockRejectedValue(new Error("database down"));
    await projectNow(kit.deps, live); // the reset is deferred
    expect(resets(kit)).toEqual([]);
    // Everyone leaves: the drop 30 s later keeps the document.
    await leaveLiveDoc(kit.deps, page.id, "s1");
    await time.advance(DROP_AFTER_MS);
    expect(getLiveDoc(page.id)).toBe(live);
    // The idle drop a REST save asks for keeps it too.
    expect(await dropIdleLiveDoc(kit.deps, page.id)).toBe(false);
    expect(getLiveDoc(page.id)).toBe(live);
    expect(await stateHolds(page.id, "OWED-TEXT")).toBe(true);
    failing.mockRestore(); // the database answers again
    // Someone opens the page again: the same document; its next pass keeps the version and resets.
    const again = await own(kit.deps, page.id);
    expect(again).toBe(live);
    await projectNow(kit.deps, live);
    expect(resets(kit)).toEqual([expect.objectContaining({ dropped: "version" })]);
    expect(JSON.stringify((await keptVersions(page.id))[0]!.snapshot)).toContain("one OWED-TEXT");
  });

  it("across a shutdown drain and a new process: the state is kept and the new build stores it as a version", async () => {
    const { page, kit, live } = await owedSetup(" DRAINED-TEXT");
    const failing = vi.spyOn(prisma.entitySnapshot, "create").mockRejectedValue(new Error("database down"));
    await projectNow(kit.deps, live);
    await drainLiveDocs(kit.deps);
    expect(await stateHolds(page.id, "DRAINED-TEXT")).toBe(true);
    expect(await keptVersions(page.id)).toHaveLength(0);
    failing.mockRestore();

    const b = makeDeps(redis, time);
    await redis.del(fenceKey(page.id)); // the old process is gone
    const fresh = await own(b.deps, page.id);
    expect(fresh.epoch).not.toBe(live.epoch); // built from the rows
    expect(clientOf(fresh).fragment.toString()).toContain("theirs");
    expect(JSON.stringify((await keptVersions(page.id))[0]!.snapshot)).toContain("one DRAINED-TEXT");
  });

  it("a build that cannot keep the stale state yet is refused (retry) and the state stays; the next build keeps it", async () => {
    const { page, live } = await owedSetup(" CRASH-TEXT");
    void live;
    __resetLiveRegistryForTests(); // the process dies before any projection
    await redis.del(fenceKey(page.id));
    const b = makeDeps(redis, time);
    vi.spyOn(prisma.entitySnapshot, "create").mockRejectedValueOnce(new Error("database down"));
    expect(await acquireLiveDoc(b.deps, page.id)).toEqual({ fenced: true });
    expect(await redis.get(fenceKey(page.id))).toBeNull();
    expect(await stateHolds(page.id, "CRASH-TEXT")).toBe(true);
    const opened = await own(b.deps, page.id);
    expect(clientOf(opened).fragment.toString()).toContain("theirs");
    expect(JSON.stringify((await keptVersions(page.id))[0]!.snapshot)).toContain("one CRASH-TEXT");
  });

  it("a clean stale state (everything projected before the rows moved) writes no version", async () => {
    const { page, user, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, " projected"), user.id);
    await time.advance(1_000); // a state save with the typing unprojected: marked
    expect(await redis.exists(unprojectedKey(page.id))).toBe(1);
    await projectNow(kit.deps, live);
    await time.advance(1_000); // a state save with nothing unprojected: the mark is cleared
    expect(await redis.exists(unprojectedKey(page.id))).toBe(0);
    __resetLiveRegistryForTests();
    await redis.del(fenceKey(page.id));
    await externalWrite(page.id, blockIds[1]!, "theirs");
    const b = makeDeps(redis, time);
    await own(b.deps, page.id);
    expect(await keptVersions(page.id)).toHaveLength(0);
  });
});

describe("R3: failures that will not pass do not hold the page", () => {
  it.each([
    ["U+0000", "nul\u0000here", "nulhere"],
    ["a lone surrogate", "half\uD800here", "half�here"],
  ])("typed %s is stored without it: the projection and a kept version both go through", async (_label, typed, stored) => {
    const { page, user, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, ` ${typed}`), user.id);
    expect(await projectNow(kit.deps, live)).toMatchObject({ status: "ok" });
    expect((await rowsOf(page.id))[0]!.plainText).toBe(`one ${stored}`);
    // The same document again: its row already holds it as it can be stored, nothing is written (fix round 4).
    const version = await versionOf(page.id);
    expect(await projectNow(kit.deps, live)).toEqual({ status: "ok", version });
    expect(await versionOf(page.id)).toBe(version);
    // And through the reset path: more typing, another writer, the version.
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, ` ${typed}`), user.id);
    await externalWrite(page.id, blockIds[1]!, "theirs");
    expect(await projectNow(kit.deps, live)).toEqual({ status: "external_write" });
    expect(resets(kit)).toEqual([expect.objectContaining({ dropped: "version" })]);
    expect(JSON.stringify((await keptVersions(page.id))[0]!.snapshot)).toContain(JSON.stringify(`one ${stored} ${stored}`).slice(1, -1));
  });

  it("a version whose author was deleted since is written without one", async () => {
    const { page, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    const gone = await prisma.user.create({ data: { clerkId: `clerk_gone_${Date.now()}`, email: `gone_${Date.now()}@local`, name: "Gone", updatedAt: new Date() } });
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, " by someone who left"), gone.id);
    await prisma.user.delete({ where: { id: gone.id } });
    await externalWrite(page.id, blockIds[1]!, "theirs");
    expect(await projectNow(kit.deps, live)).toEqual({ status: "external_write" });
    const versions = await keptVersions(page.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.authorId).toBeNull();
    expect(resets(kit)).toEqual([expect.objectContaining({ dropped: "version" })]);
  });

  it("the author deleted between the existence check and the insert: written once more, without one (fix round 4)", async () => {
    const { page, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    const gone = await prisma.user.create({ data: { clerkId: `clerk_race_${Date.now()}`, email: `race_${Date.now()}@local`, name: "Race", updatedAt: new Date() } });
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, " typed just before the account went"), gone.id);
    await externalWrite(page.id, blockIds[1]!, "theirs");

    const actual = await vi.importActual<typeof import("../../../entity-snapshot/entity-snapshot.service.js")>("../../../entity-snapshot/entity-snapshot.service.js");
    const write = vi.mocked(recordSnapshotPayload);
    write.mockClear();
    write.mockImplementationOnce(async (client, input, payload) => {
      // The existence check has answered (the version names this author); the account is deleted before the insert.
      await prisma.user.delete({ where: { id: gone.id } });
      return actual.recordSnapshotPayload(client, input, payload);
    });

    expect(await projectNow(kit.deps, live)).toEqual({ status: "external_write" });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0]![1].authorId).toBe(gone.id);
    expect(write.mock.calls[1]![1].authorId).toBeNull();
    const versions = await keptVersions(page.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.authorId).toBeNull();
    expect(JSON.stringify(versions[0]!.snapshot)).toContain("one typed just before the account went");
    // No block of the version names the deleted person either.
    expect(JSON.stringify(versions[0]!.snapshot)).not.toContain(gone.id);
    expect(resets(kit)).toEqual([expect.objectContaining({ dropped: "version" })]);
    expect(kit.logLines.some((l) => l.level === "error")).toBe(false);
  });

  it("any other failure that will not pass resets with dropped lost and an error log without the text", async () => {
    const { page, kit, live } = await owedSetup(" REFUSED-TEXT");
    const refused = vi.spyOn(prisma.entitySnapshot, "create").mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("refused by the test", { code: "P2003", clientVersion: "test" }),
    );
    expect(await projectNow(kit.deps, live)).toEqual({ status: "external_write" });
    // A foreign key refused again with no author named is not the author's: once more, and no further.
    expect(refused).toHaveBeenCalledTimes(2);
    expect(refused.mock.calls[1]![0].data.authorId).toBeNull();
    expect(resets(kit)).toEqual([expect.objectContaining({ dropped: "lost" })]);
    const errors = kit.logLines.filter((l) => l.level === "error" && l.msg.includes("will not pass"));
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors[0]!.obj)).not.toContain("REFUSED-TEXT");
    // The page works again: typing is projected.
    await applyClientUpdate(kit.deps, live, clientOf(live).type((await rowsOf(page.id))[0]!.id, " later"), live.lastActorId ?? "x");
    expect(await projectNow(kit.deps, live)).toMatchObject({ status: "ok" });
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one later");
  });
});

// ─── Fix round 4: a surrogate pair split across two text nodes ───────────────

/**
 * A paragraph whose emoji is split by a mark edge, put into the live document in this process's memory (a server
 * write). An update from a browser cannot carry such halves: Yjs writes each run as UTF-8, so they arrive as two
 * U+FFFD.
 */
async function insertSplitPair(kit: ReturnType<typeof makeDeps>, live: LiveDoc, actorId: string): Promise<string> {
  const id = browserId();
  const content = { type: "paragraph", content: [{ type: "text", text: "x\uD83D", marks: [{ type: "bold" }] }, { type: "text", text: "\uDE00y" }] };
  const block = normalizeBlock({ id, type: "paragraph", content, props: {} });
  const outcome = await applyServerOps(kit.deps, live, actorId, ({ apply }) => ({ commit: apply({ op: "insert", index: 1, block }).ok, value: null }));
  expect(outcome).toMatchObject({ status: "applied", stored: true });
  // The document holds the two halves, each in its own text node.
  expect(JSON.stringify(yDocToDoc(live.ydoc))).toContain('"x\\ud83d"');
  expect(JSON.stringify(yDocToDoc(live.ydoc))).toContain('"\\ude00y"');
  return id;
}

describe("fix round 4: a surrogate pair split across two text nodes of a live document", () => {
  it("is stored whole, and a second projection of the same document writes nothing", async () => {
    const { page, user } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    const id = await insertSplitPair(kit, live, user.id);

    const row = (await rowsOf(page.id)).find((r) => r.id === id)!;
    expect(row.plainText).toBe("x\u{1F600}y");
    expect(row.content).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "x\u{1F600}", marks: [{ type: "bold" }] }, { type: "text", text: "y" }],
    });

    const version = await versionOf(page.id);
    expect(await projectNow(kit.deps, live)).toEqual({ status: "ok", version });
    expect(await versionOf(page.id)).toBe(version);
    expect((await rowsOf(page.id)).find((r) => r.id === id)!.updatedAt).toEqual(row.updatedAt);
  });

  it("is kept whole in the version a reset writes", async () => {
    const { page, user, blockIds } = await seedPage(["one", "two"]);
    const kit = makeDeps(redis, time);
    const live = await own(kit.deps, page.id);
    await insertSplitPair(kit, live, user.id);
    await applyClientUpdate(kit.deps, live, clientOf(live).type(blockIds[0]!, " unprojected"), user.id);
    await externalWrite(page.id, blockIds[1]!, "theirs");
    expect(await projectNow(kit.deps, live)).toEqual({ status: "external_write" });
    expect(resets(kit)).toEqual([expect.objectContaining({ dropped: "version" })]);
    const kept = JSON.stringify((await keptVersions(page.id))[0]!.snapshot);
    expect(kept).toContain("x\u{1F600}");
    expect(kept).not.toContain("\uFFFD");
  });
});
