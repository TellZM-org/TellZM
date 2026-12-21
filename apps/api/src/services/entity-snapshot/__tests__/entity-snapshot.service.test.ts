/**
 * Tests for the entity-snapshot service's recordSnapshot + retention pruning.
 *
 * Strategy: drive recordSnapshot exclusively via `force: true` to avoid fake
 * timers (which break prisma.$disconnect per T6 findings). The debounced path
 * is covered by debounce.test.ts; here we cover the integration glue:
 *
 *   - workspaceId resolution via the adapter registry
 *   - sequence allocation (monotonic per entity)
 *   - row creation with correct columns
 *   - null on missing / soft-deleted entities
 *   - force supersedes any pending debounced touch (clear() invoked)
 *   - retention pruning keeps the top-N auto-snapshots
 *   - retention pruning preserves pinned + named-user labels + pre-restore +
 *     restore markers
 *
 * Uses real Prisma against the testcontainer Postgres (see vitest config +
 * global-setup.ts). The global `beforeEach` in setup.ts truncates Workspace
 * which cascades to Page → EntitySnapshot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import type { Prisma } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { writeWorkflowDefinition } from "../../workflow/definition.service.js";
import {
  __drainPrunesForTests,
  __pruneForTests,
  __resetDebounceForTests,
  deleteSnapshot,
  getSnapshot,
  listSnapshots,
  recordSnapshot,
  relabelSnapshot,
  restoreSnapshot,
  setSnapshotEmitter,
  setSnapshotPinned,
} from "../entity-snapshot.service.js";

beforeEach(() => {
  __resetDebounceForTests();
});

// ─── Test fixtures ─────────────────────────────────────────────────────────

async function seedPage(opts: { soft?: boolean } = {}) {
  const suf = Math.random().toString(36).slice(2);
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_${suf}`,
      email: `u_${suf}@local`,
      name: "Test User",
      updatedAt: new Date(),
    },
  });
  const company = await prisma.company.create({
    data: { name: "Test Co", slug: `co-${suf}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "Test Workspace",
      slug: `ws-${suf}`,
      companyId: company.id,
      updatedAt: new Date(),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const page = await prisma.page.create({
    data: {
      workspaceId: workspace.id,
      title: "T",
      ownerId: user.id,
      deletedAt: opts.soft ? new Date() : null,
      deletedById: opts.soft ? user.id : null,
    },
  });
  return { user, workspace, page };
}

/** The text of a stored paragraph in the canonical document form `{type, content:[{type:"text", text}]}`. */
function textOf(content: unknown): string {
  const node = content as { content?: Array<{ text?: string }> };
  return node.content?.[0]?.text ?? "";
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("recordSnapshot — force=true writes immediately", () => {
  it("writes a fresh snapshot at sequence=1 for a never-snapshotted page", async () => {
    const { user, page } = await seedPage();

    const result = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });

    expect(result).not.toBeNull();
    expect(result!.sequence).toBe(1);

    const row = await prisma.entitySnapshot.findUnique({ where: { id: result!.id } });
    expect(row).not.toBeNull();
    expect(row!.entityType).toBe("PAGE");
    expect(row!.entityId).toBe(page.id);
    expect(row!.source).toBe("USER");
    expect(row!.authorId).toBe(user.id);
    expect(row!.label).toBeNull();
    expect(row!.isPinned).toBe(false);
  });

  it("increments sequence monotonically across forced writes", async () => {
    const { user, page } = await seedPage();

    const a = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    const b = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    const c = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });

    expect(a!.sequence).toBe(1);
    expect(b!.sequence).toBe(2);
    expect(c!.sequence).toBe(3);
  });

  it("concurrent writers of one entity each get their own sequence (spec 079 T084, finding 3: P2002)", async () => {
    const { user, page } = await seedPage();
    // The live layer's flush, an assistant tool's version and a forced version before a replace can all run at
    // once; each used to read the same highest sequence and one of them failed on the unique key.
    const writes = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        recordSnapshot(prisma, { entityType: "PAGE", entityId: page.id, source: i % 2 === 0 ? "MCP" : "USER", authorId: user.id, force: true }),
      ),
    );
    expect(writes.map((w) => w!.sequence).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const rows = await prisma.entitySnapshot.findMany({ where: { entityType: "PAGE", entityId: page.id }, select: { sequence: true } });
    expect(rows).toHaveLength(8);
    await __drainPrunesForTests();
  });

  it("a sequence another process took meanwhile is read again and the next one used (T084)", async () => {
    const { user, page } = await seedPage();
    await recordSnapshot(prisma, { entityType: "PAGE", entityId: page.id, source: "USER", authorId: user.id, force: true });
    // As if another process had inserted sequence 1 between this writer's read and its insert.
    const stale = vi.spyOn(prisma.entitySnapshot, "findFirst").mockResolvedValueOnce(null);
    try {
      const second = await recordSnapshot(prisma, { entityType: "PAGE", entityId: page.id, source: "MCP", authorId: user.id, force: true });
      expect(second!.sequence).toBe(2);
    } finally {
      stale.mockRestore();
    }
    await __drainPrunesForTests();
  });

  it("returns null when the entity does not exist (no workspaceId)", async () => {
    const result = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: "does-not-exist",
      source: "USER",
      authorId: null,
      force: true,
    });
    expect(result).toBeNull();
  });

  it("returns null when the entity is soft-deleted", async () => {
    const { user, page } = await seedPage({ soft: true });
    const result = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(result).toBeNull();
  });

  it("persists the supplied label on a forced write", async () => {
    const { user, page } = await seedPage();
    const result = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      label: "checkpoint Alpha",
      force: true,
    });
    expect(result).not.toBeNull();
    const row = await prisma.entitySnapshot.findUnique({ where: { id: result!.id } });
    expect(row!.label).toBe("checkpoint Alpha");
  });
});

describe("recordSnapshot — force=false (debounced) returns null inline", () => {
  it("returns null without inserting any row synchronously", async () => {
    const { user, page } = await seedPage();

    const result = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      // no force
    });

    expect(result).toBeNull();
    // Nothing was written by the synchronous call. The debounced flush is
    // covered by debounce.test.ts; we don't assert on it here.
    const count = await prisma.entitySnapshot.count({
      where: { entityType: "PAGE", entityId: page.id },
    });
    expect(count).toBe(0);
  });
});

describe("recordSnapshot — force supersedes a pending debounced touch", () => {
  it("force after a debounced touch produces exactly one row and no stale duplicate", async () => {
    const { user, page } = await seedPage();

    // Queue up a debounced touch.
    const queued = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
    });
    expect(queued).toBeNull();

    // Force should clear the pending entry AND write inline.
    const forced = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(forced).not.toBeNull();
    expect(forced!.sequence).toBe(1);

    // Confirm there's exactly one row, not a forced + a stale debounced.
    const rows = await prisma.entitySnapshot.findMany({
      where: { entityType: "PAGE", entityId: page.id },
    });
    expect(rows).toHaveLength(1);
  });
});

describe("retention pruning", () => {
  it("keeps the latest RETENTION_CAP[PAGE]=50 auto-snapshots and drops older auto-snapshots", async () => {
    const { user, page } = await seedPage();

    // Insert 52 forced auto-snapshots (no label).
    for (let i = 0; i < 52; i++) {
      await recordSnapshot(prisma, {
        entityType: "PAGE",
        entityId: page.id,
        source: "USER",
        authorId: user.id,
        force: true,
      });
    }

    // Await the fire-and-forget prune fleet before asserting. Concurrent
    // prunes from the 52-write flood compute their own keepIds snapshot and
    // can race; drain settles them so the final state reflects every prune.
    await __drainPrunesForTests();
    // Belt-and-suspenders: one more deterministic prune pass after the fleet
    // settles, then drain that too.
    await __pruneForTests("PAGE", page.id);
    await __drainPrunesForTests();

    const count = await prisma.entitySnapshot.count({
      where: { entityType: "PAGE", entityId: page.id },
    });
    expect(count).toBe(50);

    // The surviving rows should be the latest 50 (sequence 3..52).
    const surviving = await prisma.entitySnapshot.findMany({
      where: { entityType: "PAGE", entityId: page.id },
      orderBy: { sequence: "asc" },
      select: { sequence: true },
    });
    expect(surviving[0]!.sequence).toBe(3);
    expect(surviving[surviving.length - 1]!.sequence).toBe(52);
  });

  it("preserves named user checkpoints, pinned rows, pre-restore safety, and restore markers across pruning", async () => {
    const { user, page } = await seedPage();

    // 5 named user checkpoints (labels A..E) — these must survive.
    const namedLabels = ["A", "B", "C", "D", "E"];
    for (const lbl of namedLabels) {
      await recordSnapshot(prisma, {
        entityType: "PAGE",
        entityId: page.id,
        source: "USER",
        authorId: user.id,
        label: `checkpoint ${lbl}`,
        force: true,
      });
    }

    // 1 pre-restore safety + 1 restore marker — also must survive.
    await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "SYSTEM",
      authorId: user.id,
      label: "pre-restore:seq-99",
      force: true,
    });
    await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "SYSTEM",
      authorId: user.id,
      label: "restore:from-seq-3",
      force: true,
    });

    // 1 pinned auto-snapshot — pin it after creation; must survive too.
    const pinSeed = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(pinSeed).not.toBeNull();
    // Drain the inline prune from pinSeed's write before flipping isPinned
    // so the flag is unambiguously visible to every subsequent prune.
    await __drainPrunesForTests();
    await prisma.entitySnapshot.update({
      where: { id: pinSeed!.id },
      data: { isPinned: true },
    });

    // Now flood with 50 unnamed auto-snapshots — pruning trims the oldest
    // auto-snapshots but spares everything above.
    for (let i = 0; i < 50; i++) {
      await recordSnapshot(prisma, {
        entityType: "PAGE",
        entityId: page.id,
        source: "USER",
        authorId: user.id,
        force: true,
      });
    }

    // Settle the in-flight prune fleet, then run one final deterministic
    // prune pass and drain that too. See the cap-50 test for the rationale.
    await __drainPrunesForTests();
    await __pruneForTests("PAGE", page.id);
    await __drainPrunesForTests();

    // All 5 named checkpoints survive.
    for (const lbl of namedLabels) {
      const row = await prisma.entitySnapshot.findFirst({
        where: { entityType: "PAGE", entityId: page.id, label: `checkpoint ${lbl}` },
      });
      expect(row, `named checkpoint ${lbl} should survive pruning`).not.toBeNull();
    }

    // Pre-restore + restore markers survive.
    const preRestore = await prisma.entitySnapshot.findFirst({
      where: {
        entityType: "PAGE",
        entityId: page.id,
        label: { startsWith: "pre-restore:" },
      },
    });
    expect(preRestore).not.toBeNull();

    const restoreMarker = await prisma.entitySnapshot.findFirst({
      where: {
        entityType: "PAGE",
        entityId: page.id,
        label: { startsWith: "restore:" },
      },
    });
    expect(restoreMarker).not.toBeNull();

    // Pinned row survives.
    const pinned = await prisma.entitySnapshot.findUnique({ where: { id: pinSeed!.id } });
    expect(pinned).not.toBeNull();
    expect(pinned!.isPinned).toBe(true);
  });

  it("treats labels starting with 'mcp:' as auto-snapshots (prunable)", async () => {
    const { user, page } = await seedPage();

    // Insert 1 mcp-labelled snapshot then flood with 50 unnamed.
    // The mcp-labelled one should be dropped (cap=50, position 1/51).
    await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "MCP",
      authorId: user.id,
      label: "mcp:claude-update_page",
      force: true,
    });
    for (let i = 0; i < 50; i++) {
      await recordSnapshot(prisma, {
        entityType: "PAGE",
        entityId: page.id,
        source: "USER",
        authorId: user.id,
        force: true,
      });
    }
    // Drain the prune fleet, then run a deterministic final pass.
    await __drainPrunesForTests();
    await __pruneForTests("PAGE", page.id);
    await __drainPrunesForTests();

    const count = await prisma.entitySnapshot.count({
      where: { entityType: "PAGE", entityId: page.id },
    });
    expect(count).toBe(50);

    const mcpRow = await prisma.entitySnapshot.findFirst({
      where: { entityType: "PAGE", entityId: page.id, label: "mcp:claude-update_page" },
    });
    expect(mcpRow).toBeNull();
  });
});

describe("entity-snapshot read & manage", () => {
  /**
   * Insert N forced auto-snapshots for the given page. Returns the resulting
   * snapshot ids in insertion order (so the LAST element is the newest).
   * Drains the prune fleet so subsequent reads are deterministic.
   */
  async function seedSnapshots(
    pageId: string,
    userId: string,
    count: number,
  ): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const r = await recordSnapshot(prisma, {
        entityType: "PAGE",
        entityId: pageId,
        source: "USER",
        authorId: userId,
        force: true,
      });
      expect(r).not.toBeNull();
      ids.push(r!.id);
    }
    await __drainPrunesForTests();
    return ids;
  }

  it("listSnapshots returns rows newest-first", async () => {
    const { user, page } = await seedPage();
    const ids = await seedSnapshots(page.id, user.id, 3);

    const { items, nextCursor } = await listSnapshots(prisma, {
      entityType: "PAGE",
      entityId: page.id,
    });

    expect(nextCursor).toBeNull();
    expect(items).toHaveLength(3);
    // Newest-first: the last inserted id is at index 0.
    expect(items[0]!.id).toBe(ids[2]);
    expect(items[1]!.id).toBe(ids[1]);
    expect(items[2]!.id).toBe(ids[0]);
    expect(items[0]!.sequence).toBe(3);
    expect(items[2]!.sequence).toBe(1);
  });

  it("listSnapshots honors limit and returns nextCursor when more rows exist", async () => {
    const { user, page } = await seedPage();
    await seedSnapshots(page.id, user.id, 5);

    const { items, nextCursor } = await listSnapshots(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      limit: 3,
    });

    expect(items).toHaveLength(3);
    expect(nextCursor).not.toBeNull();
    expect(nextCursor).toBe(items[items.length - 1]!.id);
  });

  it("listSnapshots cursor pagination — page 1 + page 2 cover every row with no overlap", async () => {
    const { user, page } = await seedPage();
    const ids = await seedSnapshots(page.id, user.id, 5);

    const page1 = await listSnapshots(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      limit: 3,
    });
    expect(page1.items).toHaveLength(3);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listSnapshots(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      limit: 3,
      cursor: page1.nextCursor!,
    });
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).toBeNull();

    const seenIds = [...page1.items, ...page2.items].map((r) => r.id);
    // No overlap between pages.
    expect(new Set(seenIds).size).toBe(seenIds.length);
    // Combined equals every inserted id.
    expect(new Set(seenIds)).toEqual(new Set(ids));
  });

  it("listSnapshots returns metadata only — items have no payload key", async () => {
    const { user, page } = await seedPage();
    await seedSnapshots(page.id, user.id, 1);

    const { items } = await listSnapshots(prisma, {
      entityType: "PAGE",
      entityId: page.id,
    });

    expect(items).toHaveLength(1);
    // The metadata DTO never exposes the heavy `snapshot` JSON column. We
    // assert on the key set so a future refactor that accidentally widens the
    // shape gets caught here.
    expect(items[0]).not.toHaveProperty("payload");
    expect(items[0]).not.toHaveProperty("snapshot");
  });

  it("getSnapshot returns the row plus full payload", async () => {
    const { user, page } = await seedPage();
    const [id] = await seedSnapshots(page.id, user.id, 1);

    const result = await getSnapshot(prisma, id!);
    expect(result).not.toBeNull();
    expect(result!.id).toBe(id);
    expect(result!.entityType).toBe("PAGE");
    expect(result!.payload).toBeDefined();
    // Page adapter payloads carry an entityType discriminator + title + blocks.
    expect(result!.payload.entityType).toBe("PAGE");
  });

  it("getSnapshot returns null for a missing id", async () => {
    const result = await getSnapshot(prisma, "nonexistent-id-zzz");
    expect(result).toBeNull();
  });

  it("setSnapshotPinned flips the flag; returns null for a missing id", async () => {
    const { user, page } = await seedPage();
    const [id] = await seedSnapshots(page.id, user.id, 1);

    const pinned = await setSnapshotPinned(prisma, id!, true);
    expect(pinned).not.toBeNull();
    expect(pinned!.isPinned).toBe(true);

    const row = await prisma.entitySnapshot.findUnique({ where: { id: id! } });
    expect(row!.isPinned).toBe(true);

    const missing = await setSnapshotPinned(prisma, "nonexistent-id-zzz", true);
    expect(missing).toBeNull();
  });

  it("relabelSnapshot sets a label, clears it with null, and returns null for missing id", async () => {
    const { user, page } = await seedPage();
    const [id] = await seedSnapshots(page.id, user.id, 1);

    const named = await relabelSnapshot(prisma, id!, "New label");
    expect(named).not.toBeNull();
    expect(named!.label).toBe("New label");

    const cleared = await relabelSnapshot(prisma, id!, null);
    expect(cleared).not.toBeNull();
    expect(cleared!.label).toBeNull();

    const missing = await relabelSnapshot(prisma, "nonexistent-id-zzz", "x");
    expect(missing).toBeNull();
  });

  it("deleteSnapshot removes a row, rejects pinned + pre-restore, no-ops on missing id", async () => {
    const { user, page } = await seedPage();

    // Plain auto-snapshot — deletes cleanly.
    const plain = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    await __drainPrunesForTests();
    await deleteSnapshot(prisma, plain!.id);
    const plainRow = await prisma.entitySnapshot.findUnique({ where: { id: plain!.id } });
    expect(plainRow).toBeNull();

    // Pinned snapshot — refuses.
    const pinnedSeed = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    await __drainPrunesForTests();
    await prisma.entitySnapshot.update({
      where: { id: pinnedSeed!.id },
      data: { isPinned: true },
    });
    await expect(deleteSnapshot(prisma, pinnedSeed!.id)).rejects.toThrow(/pinned/i);
    const pinnedRow = await prisma.entitySnapshot.findUnique({
      where: { id: pinnedSeed!.id },
    });
    expect(pinnedRow).not.toBeNull();

    // Pre-restore safety snapshot — refuses.
    const preRestore = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "SYSTEM",
      authorId: user.id,
      label: "pre-restore:seq-1",
      force: true,
    });
    await __drainPrunesForTests();
    await expect(deleteSnapshot(prisma, preRestore!.id)).rejects.toThrow(/pre-restore/i);
    const preRestoreRow = await prisma.entitySnapshot.findUnique({
      where: { id: preRestore!.id },
    });
    expect(preRestoreRow).not.toBeNull();

    // Missing id — silent no-op (does NOT throw).
    await expect(deleteSnapshot(prisma, "nonexistent-id-zzz")).resolves.toBeUndefined();
  });
});

// ─── restoreSnapshot ───────────────────────────────────────────────────────
//
// The restore flow is a three-step composition:
//   1. force-record a SYSTEM safety snapshot of the live state
//      (label="pre-restore:<targetId>"),
//   2. apply the target payload via the adapter inside a single transaction,
//   3. force-record a USER snapshot of the restored state
//      (label="restore:from-seq-<targetSequence>") — the new HEAD.
// These tests assert the observable end state (entity matches v1) AND the
// snapshot-history side effect (three rows, with the right labels/sources).

describe("restoreSnapshot", () => {
  it("restores a page atomically and writes pre-restore + post-restore rows", async () => {
    const { user, page } = await seedPage();

    // Seed v1 state: title "v1" + 2 blocks.
    await prisma.page.update({
      where: { id: page.id },
      data: { title: "v1" },
    });
    await prisma.pageBlock.createMany({
      data: [
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "v1-A" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 1,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "v1-B" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 2,
          createdById: user.id,
        },
      ],
    });

    // Snapshot v1 (sequence 1).
    const v1 = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(v1).not.toBeNull();
    expect(v1!.sequence).toBe(1);
    await __drainPrunesForTests();

    // Mutate to v2 state: title "v2" + 3 different blocks.
    await prisma.page.update({
      where: { id: page.id },
      data: { title: "v2" },
    });
    await prisma.pageBlock.deleteMany({ where: { pageId: page.id } });
    await prisma.pageBlock.createMany({
      data: [
        {
          pageId: page.id,
          type: "heading",
          content: { text: "v2-X" } as Prisma.InputJsonValue,
          props: { level: 1 } as Prisma.InputJsonValue,
          position: 1,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "v2-Y" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 2,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "v2-Z" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 3,
          createdById: user.id,
        },
      ],
    });

    // Restore v1.
    const result = await restoreSnapshot(prisma, v1!.id, user.id);
    await __drainPrunesForTests();

    // Observable entity state matches v1 exactly.
    const restoredPage = await prisma.page.findUnique({ where: { id: page.id } });
    expect(restoredPage!.title).toBe("v1");
    const restoredBlocks = await prisma.pageBlock.findMany({
      where: { pageId: page.id },
      orderBy: { position: "asc" },
    });
    expect(restoredBlocks).toHaveLength(2);
    // Rows are stored in the canonical document form (spec 079): the text sits in the
    // node's text leaf, and the plainText column carries it.
    expect(restoredBlocks.map((b) => textOf(b.content))).toEqual([
      "v1-A",
      "v1-B",
    ]);
    expect(restoredBlocks.map((b) => b.plainText)).toEqual(["v1-A", "v1-B"]);

    // Snapshot history: exactly three rows for this page.
    //   seq 1 — original v1 USER checkpoint (no label)
    //   seq 2 — pre-restore safety SYSTEM snapshot of the v2 state
    //   seq 3 — post-restore USER HEAD (restore:from-seq-1)
    const rows = await prisma.entitySnapshot.findMany({
      where: { entityType: "PAGE", entityId: page.id },
      orderBy: { sequence: "asc" },
      select: { sequence: true, label: true, source: true },
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ sequence: 1, label: null, source: "USER" });
    expect(rows[1]!.sequence).toBe(2);
    expect(rows[1]!.source).toBe("SYSTEM");
    expect(rows[1]!.label?.startsWith("pre-restore:")).toBe(true);
    expect(rows[1]!.label).toBe(`pre-restore:${v1!.id}`);
    expect(rows[2]!.sequence).toBe(3);
    expect(rows[2]!.source).toBe("USER");
    expect(rows[2]!.label).toBe("restore:from-seq-1");

    // The function returns the new HEAD — sequence 3, USER source.
    expect(result.newSnapshot.sequence).toBe(3);
    const headRow = await prisma.entitySnapshot.findUnique({
      where: { id: result.newSnapshot.id },
      select: { sequence: true, label: true, source: true },
    });
    expect(headRow).toMatchObject({
      sequence: 3,
      source: "USER",
      label: "restore:from-seq-1",
    });
  });

  it("throws 'Snapshot not found' for a missing snapshotId", async () => {
    await expect(
      restoreSnapshot(prisma, "nonexistent-snapshot-id-zzz", "any-actor"),
    ).rejects.toThrow("Snapshot not found");
  });

  it("re-applies blocks atomically — replaces [X,Y,Z,W] with [A,B,C] exactly", async () => {
    const { user, page } = await seedPage();

    // Seed page with blocks [A, B, C].
    await prisma.pageBlock.createMany({
      data: [
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "A" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 1,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "B" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 2,
          createdById: user.id,
        },
        {
          pageId: page.id,
          type: "paragraph",
          content: { text: "C" } as Prisma.InputJsonValue,
          props: {} as Prisma.InputJsonValue,
          position: 3,
          createdById: user.id,
        },
      ],
    });
    const snap = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(snap).not.toBeNull();
    await __drainPrunesForTests();

    // Replace with blocks [X, Y, Z, W].
    await prisma.pageBlock.deleteMany({ where: { pageId: page.id } });
    await prisma.pageBlock.createMany({
      data: ["X", "Y", "Z", "W"].map((t, i) => ({
        pageId: page.id,
        type: "paragraph",
        content: { text: t } as Prisma.InputJsonValue,
        props: {} as Prisma.InputJsonValue,
        position: i + 1,
        createdById: user.id,
      })),
    });

    // Restore — expect ONLY [A, B, C] to remain.
    const result = await restoreSnapshot(prisma, snap!.id, user.id);
    await __drainPrunesForTests();

    const blocks = await prisma.pageBlock.findMany({
      where: { pageId: page.id },
      orderBy: { position: "asc" },
      select: { content: true },
    });
    expect(blocks).toHaveLength(3);
    expect(blocks.map((b) => textOf(b.content))).toEqual(["A", "B", "C"]);

    // Cross-check: the post-restore HEAD's payload reflects what was restored.
    const head = await getSnapshot(prisma, result.newSnapshot.id);
    expect(head).not.toBeNull();
    expect(head!.payload.entityType).toBe("PAGE");
    // The page payload variant carries `blocks`. We use a runtime narrowing
    // check (not a cast) so a future shape change surfaces here instead of
    // silently passing.
    if (head!.payload.entityType !== "PAGE") {
      throw new Error("expected PAGE payload variant on post-restore HEAD");
    }
    expect(head!.payload.blocks).toHaveLength(3);
    expect(head!.payload.blocks.map((b) => textOf(b.content))).toEqual([
      "A",
      "B",
      "C",
    ]);
  });

  it("restoring a workflow replaces rules atomically — 5 rules become the original 3", async () => {
    // Seed workspace + user + workflow with 3 rules.
    const suf = Math.random().toString(36).slice(2);
    const user = await prisma.user.create({
      data: {
        clerkId: `clerk_${suf}`,
        email: `u_${suf}@local`,
        name: "Test User",
        updatedAt: new Date(),
      },
    });
    const co = await prisma.company.create({
      data: { name: "Test Co", slug: `co-${suf}` },
    });
    const workspace = await prisma.workspace.create({
      data: { name: "Test Workspace", slug: `ws-${suf}`, companyId: co.id, updatedAt: new Date() },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
    });
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: workspace.id,
        name: "WF",
        isActive: true,
        createdById: user.id,
        ownerId: user.id,
      },
    });

    // Rules are saved through the definition service, as the app saves them (spec 080).
    // A rule is told apart by its notification title.
    const titled = (title: string): workflowV2.RuleInput => ({
      trigger: { type: "task.created", config: {} },
      conditions: { match: "all", items: [] },
      steps: [
        {
          id: "n1",
          kind: "action",
          type: "notification.send",
          config: { recipients: [{ kind: "user", userId: user.id }], title },
          stopOnError: true,
        },
      ],
      layout: {},
      isActive: true,
      runOnWorkflowChanges: false,
    });
    const saveRules = (rules: workflowV2.RuleInput[]) =>
      prisma.$transaction(async (tx) => {
        const current = await tx.workflow.findUniqueOrThrow({
          where: { id: workflow.id },
          select: { version: true },
        });
        const result = await writeWorkflowDefinition(tx, {
          workflowId: workflow.id,
          actorId: user.id,
          save: { version: current.version, name: "WF", rules },
        });
        if (!result.ok) throw new Error(`fixture save refused: ${result.message}`);
      });

    // Original 3 rules: titles "orig-0/1/2".
    await saveRules([0, 1, 2].map((i) => titled(`orig-${i}`)));

    const snap = await recordSnapshot(prisma, {
      entityType: "WORKFLOW",
      entityId: workflow.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(snap).not.toBeNull();
    await __drainPrunesForTests();

    // Replace with 5 NEW rules: titles "new-0..4".
    await saveRules([0, 1, 2, 3, 4].map((i) => titled(`new-${i}`)));

    // Restore — expect exactly 3 original rules.
    await restoreSnapshot(prisma, snap!.id, user.id);
    await __drainPrunesForTests();

    const rules = await prisma.workflowRule.findMany({
      where: { workflowId: workflow.id },
      orderBy: { sortOrder: "asc" },
      select: { steps: true, sortOrder: true },
    });
    expect(rules).toHaveLength(3);
    expect(rules.map((r) => r.steps)).toEqual([
      titled("orig-0").steps,
      titled("orig-1").steps,
      titled("orig-2").steps,
    ]);
    // sortOrder is reset to array index on apply (per workflow adapter contract).
    expect(rules.map((r) => r.sortOrder)).toEqual([0, 1, 2]);
  });
});

// ─── Socket emitter (T14) ──────────────────────────────────────────────────
//
// The service exposes a `setSnapshotEmitter(fn)` "emitter slot" wired from
// index.ts after the socket plugin decorates fastify.socketService. Tests
// install a spy callback to observe `snapshot:created`, `snapshot:pinned`,
// and `snapshot:restored` events without spinning up a real Socket.io server.
// Each test restores the emitter to null in afterEach so the spy never leaks
// across files — failing to clean up would cause every subsequent prisma
// write to invoke a dead spy.

describe("socket event emission", () => {
  type EmittedEvent = { event: string; room: string; payload: unknown };

  let emitted: EmittedEvent[] = [];

  beforeEach(() => {
    emitted = [];
    setSnapshotEmitter((event, room, payload) => {
      emitted.push({ event, room, payload });
    });
  });

  afterEach(() => {
    // Critical: drop the spy so it doesn't leak into the next test file.
    setSnapshotEmitter(null);
  });

  it("emits snapshot:created with the workspace room + entity payload on forced writeSnapshot", async () => {
    const { user, workspace, page } = await seedPage();

    const result = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(result).not.toBeNull();
    await __drainPrunesForTests();

    const created = emitted.find((e) => e.event === "snapshot:created");
    expect(created, "snapshot:created should have been emitted").toBeDefined();
    expect(created!.room).toBe(`workspace:${workspace.id}`);
    expect(created!.payload).toMatchObject({
      entityType: "PAGE",
      entityId: page.id,
      snapshotId: result!.id,
      source: "USER",
      authorId: user.id,
    });
  });

  it("emits snapshot:pinned when setSnapshotPinned flips the flag", async () => {
    const { user, workspace, page } = await seedPage();

    const snap = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(snap).not.toBeNull();
    await __drainPrunesForTests();

    // Drop the create event so we can assert specifically on the pin event.
    emitted = [];

    const pinned = await setSnapshotPinned(prisma, snap!.id, true);
    expect(pinned).not.toBeNull();

    const pinEvent = emitted.find((e) => e.event === "snapshot:pinned");
    expect(pinEvent, "snapshot:pinned should have been emitted").toBeDefined();
    expect(pinEvent!.room).toBe(`workspace:${workspace.id}`);
    expect(pinEvent!.payload).toEqual({
      snapshotId: snap!.id,
      isPinned: true,
    });

    // Setting it back to false also emits.
    emitted = [];
    await setSnapshotPinned(prisma, snap!.id, false);
    const unpinEvent = emitted.find((e) => e.event === "snapshot:pinned");
    expect(unpinEvent).toBeDefined();
    expect(unpinEvent!.payload).toEqual({
      snapshotId: snap!.id,
      isPinned: false,
    });
  });

  it("emits snapshot:restored after restoreSnapshot completes", async () => {
    const { user, workspace, page } = await seedPage();

    // Seed a payload with one block so the adapter has something to serialize.
    await prisma.pageBlock.create({
      data: {
        pageId: page.id,
        type: "paragraph",
        content: { text: "v1" } as Prisma.InputJsonValue,
        props: {} as Prisma.InputJsonValue,
        position: 1,
        createdById: user.id,
      },
    });

    const v1 = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(v1).not.toBeNull();
    await __drainPrunesForTests();

    // Clear the noise from v1's snapshot:created so we assert only on the
    // restore-flow events below.
    emitted = [];

    const result = await restoreSnapshot(prisma, v1!.id, user.id);
    await __drainPrunesForTests();

    // restoreSnapshot internally records a pre-restore safety snapshot AND a
    // post-restore HEAD; each emits its own snapshot:created. The
    // high-level snapshot:restored is what the UI subscribes to.
    const restoreEvent = emitted.find((e) => e.event === "snapshot:restored");
    expect(restoreEvent, "snapshot:restored should have been emitted").toBeDefined();
    expect(restoreEvent!.room).toBe(`workspace:${workspace.id}`);
    expect(restoreEvent!.payload).toEqual({
      entityType: "PAGE",
      entityId: page.id,
      snapshotId: result.newSnapshot.id,
    });

    // Sanity: the two intermediate snapshot:created events should also be
    // present (pre-restore safety + post-restore HEAD).
    const createdEvents = emitted.filter((e) => e.event === "snapshot:created");
    expect(createdEvents).toHaveLength(2);
  });

  it("emits snapshot:updated when relabelSnapshot writes a new label", async () => {
    const { user, workspace, page } = await seedPage();

    const snap = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(snap).not.toBeNull();
    await __drainPrunesForTests();
    emitted = []; // drop the snapshot:created noise

    const relabeled = await relabelSnapshot(prisma, snap!.id, "Production cut");
    expect(relabeled).not.toBeNull();

    const updateEvent = emitted.find((e) => e.event === "snapshot:updated");
    expect(updateEvent, "snapshot:updated should have been emitted").toBeDefined();
    expect(updateEvent!.room).toBe(`workspace:${workspace.id}`);
    expect(updateEvent!.payload).toEqual({
      snapshotId: snap!.id,
      label: "Production cut",
    });

    // Clearing the label also emits with `label: null`.
    emitted = [];
    await relabelSnapshot(prisma, snap!.id, null);
    const cleared = emitted.find((e) => e.event === "snapshot:updated");
    expect(cleared).toBeDefined();
    expect(cleared!.payload).toEqual({ snapshotId: snap!.id, label: null });
  });

  it("emits snapshot:deleted when deleteSnapshot removes the row", async () => {
    const { user, workspace, page } = await seedPage();

    const snap = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(snap).not.toBeNull();
    await __drainPrunesForTests();
    emitted = []; // drop the snapshot:created noise

    await deleteSnapshot(prisma, snap!.id);

    const deletedEvent = emitted.find((e) => e.event === "snapshot:deleted");
    expect(deletedEvent, "snapshot:deleted should have been emitted").toBeDefined();
    expect(deletedEvent!.room).toBe(`workspace:${workspace.id}`);
    expect(deletedEvent!.payload).toEqual({ snapshotId: snap!.id });

    // Row really gone.
    const row = await prisma.entitySnapshot.findUnique({ where: { id: snap!.id } });
    expect(row).toBeNull();
  });

  it("does NOT emit snapshot:deleted when the target id was missing", async () => {
    // deleteSnapshot returns silently on a missing id (no-op). It should
    // emit nothing because there is no row to broadcast about.
    await deleteSnapshot(prisma, "00000000-0000-0000-0000-000000000000");

    const deletedEvent = emitted.find((e) => e.event === "snapshot:deleted");
    expect(deletedEvent).toBeUndefined();
  });

  it("setSnapshotEmitter(null) silences subsequent emissions", async () => {
    // Install a spy, then remove it before the write. The recordSnapshot
    // call should still succeed but emit nothing.
    const spy = vi.fn();
    setSnapshotEmitter(spy);
    setSnapshotEmitter(null);

    const { user, page } = await seedPage();
    const result = await recordSnapshot(prisma, {
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
      force: true,
    });
    expect(result).not.toBeNull();
    await __drainPrunesForTests();

    expect(spy).not.toHaveBeenCalled();
  });
});

// ─── canEditEntity cross-workspace gate (post-review fix 1) ────────────────
//
// canEditEntity accepts an optional `expectedWorkspaceId` that the caller
// pins (the MCP path passes `ctx.connection.workspaceId`). When the entity's
// actual workspace doesn't match, the helper short-circuits to `false` BEFORE
// consulting the per-entity ACL. This is defense-in-depth against a future
// entity kind whose ACL helper might forget to verify workspaceId.

describe("canEditEntity — workspace tenancy gate", () => {
  it("returns false when expectedWorkspaceId doesn't match the entity's actual workspace", async () => {
    const { canEditEntity } = await import("../permissions.js");
    const w1 = await seedPage();
    const w2 = await seedPage();
    // Owner of w1's page tries to access w2's page while claiming w1 — should
    // be rejected on the workspace mismatch BEFORE the per-entity ACL runs.
    const allowed = await canEditEntity(
      prisma,
      w1.user.id,
      "PAGE",
      w2.page.id,
      w1.workspace.id, // expected workspaceId is w1's — mismatch with w2.page
    );
    expect(allowed).toBe(false);
  });

  it("returns true when expectedWorkspaceId matches and the per-entity ACL grants access", async () => {
    const { canEditEntity } = await import("../permissions.js");
    const { user, workspace, page } = await seedPage();
    // Owner of the workspace can edit their own page; pass the correct
    // workspaceId so the gate is satisfied and the per-entity ACL runs.
    const allowed = await canEditEntity(prisma, user.id, "PAGE", page.id, workspace.id);
    expect(allowed).toBe(true);
  });

  it("preserves existing behavior when expectedWorkspaceId is omitted (backward-compat)", async () => {
    // REST callers don't pass the arg; the helper falls through to the
    // per-entity ACL as before. The owner can edit their own page.
    const { canEditEntity } = await import("../permissions.js");
    const { user, page } = await seedPage();
    const allowed = await canEditEntity(prisma, user.id, "PAGE", page.id);
    expect(allowed).toBe(true);
  });
});
