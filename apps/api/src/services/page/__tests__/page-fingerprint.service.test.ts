import { beforeEach, describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import {
  computeFingerprint,
  getPageFingerprints,
  MAX_FINGERPRINT_PAGES,
} from "../page-fingerprint.service.js";

type Page = { id: string; updatedAt: Date; contentVersion: number; deletedAt: Date | null; workspaceId?: string; projectId?: string };
type Block = { pageId: string; updatedAt: Date };

const T0 = new Date("2026-10-01T00:00:00Z");
const T1 = new Date("2026-10-02T00:00:00Z");
const T2 = new Date("2026-10-03T00:00:00Z");

let w: AccessWorld;
beforeEach(async () => {
  w = await accessWorld();
});

function page(id: string, extra: Partial<Page> = {}): Page {
  return { id, updatedAt: T0, contentVersion: 0, deletedAt: null, ...extra };
}

/** The answer for a workspace that holds exactly these pages. */
async function fp(pages: Page[], blocks: Block[], ids = ["p1"], userId = w.owner) {
  await prisma.page.deleteMany({ where: { id: { in: pages.map((p) => p.id) } } });
  for (const row of pages) await prisma.page.create({ data: { workspaceId: w.workspaceId, ownerId: w.owner, title: `Title ${row.id}`, ...row } });
  for (const [position, row] of blocks.entries()) {
    await prisma.pageBlock.create({ data: { ...row, type: "paragraph", content: {}, position, createdById: w.owner } });
  }
  const r = await getPageFingerprints(prisma, w.workspaceId, userId, ids);
  if ("error" in r) throw new Error(r.message);
  return r.data.items;
}

describe("getPageFingerprints", () => {
  it("returns one fingerprint per page, in the order asked, with the page's figures", async () => {
    const items = await fp([page("p1"), page("p2")], [{ pageId: "p1", updatedAt: T1 }], ["p2", "p1"]);
    expect(items.map((i) => i.pageId)).toEqual(["p2", "p1"]);
    expect(items[1]).toMatchObject({ title: "Title p1", blockCount: 1, lastBlockUpdatedAt: T1.toISOString() });
    expect(items[0]).toMatchObject({ blockCount: 0, lastBlockUpdatedAt: null });
  });

  it("changes when a block is written, whether or not the page's own updatedAt moved", async () => {
    // Every block write bumps contentVersion; the fingerprint hashes updatedAt and contentVersion.
    const blocks = [{ pageId: "p1", updatedAt: T1 }];
    const [before] = await fp([page("p1", { contentVersion: 3 })], blocks);
    const [after] = await fp([page("p1", { contentVersion: 4 })], blocks);
    expect(before).toHaveProperty("fingerprint");
    expect((before as { fingerprint: string }).fingerprint).not.toBe((after as { fingerprint: string }).fingerprint);
  });

  it("changes when the page's updatedAt moves", async () => {
    const [before] = await fp([page("p1", { updatedAt: T0 })], []);
    const [after] = await fp([page("p1", { updatedAt: T2 })], []);
    expect((before as { fingerprint: string }).fingerprint).not.toBe((after as { fingerprint: string }).fingerprint);
  });

  it("does not depend on the blocks themselves, only on the page's version", async () => {
    const [few] = await fp([page("p1", { contentVersion: 2 })], [{ pageId: "p1", updatedAt: T1 }]);
    const [many] = await fp([page("p1", { contentVersion: 2 })], [{ pageId: "p1", updatedAt: T1 }, { pageId: "p1", updatedAt: T2 }]);
    expect((few as { fingerprint: string }).fingerprint).toBe((many as { fingerprint: string }).fingerprint);
    expect(few).toMatchObject({ blockCount: 1 });
    expect(many).toMatchObject({ blockCount: 2 });
  });

  it("is stable while nothing changes", async () => {
    const blocks = [{ pageId: "p1", updatedAt: T1 }];
    const [a] = await fp([page("p1")], blocks);
    const [b] = await fp([page("p1")], blocks);
    expect(a).toEqual(b);
    expect((a as { fingerprint: string }).fingerprint).toBe(computeFingerprint(T0, 0));
  });

  it("marks deleted, unknown, closed and other-workspace pages missing without saying which", async () => {
    const elsewhere = await accessWorld();
    const lena = await w.person("Lena", { view: "own" });
    const items = await fp(
      [
        page("gone", { deletedAt: T1 }),
        page("other", { workspaceId: elsewhere.workspaceId }),
        page("closed", { projectId: await w.project() }),
        page("mine", { projectId: await w.project([lena]) }),
      ],
      [],
      ["gone", "other", "nope", "closed", "mine"],
      lena,
    );
    expect(items.slice(0, 4)).toEqual(["gone", "other", "nope", "closed"].map((pageId) => ({ pageId, missing: true })));
    expect(items[4]).toMatchObject({ title: "Title mine" });
  });

  it("refuses a caller who is not a member of the workspace", async () => {
    const r = await getPageFingerprints(prisma, w.workspaceId, await w.user("Stranger"), ["p1"]);
    expect(r).toMatchObject({ error: "FORBIDDEN" });
  });

  it("refuses an empty list and more than the limit", async () => {
    expect(await getPageFingerprints(prisma, w.workspaceId, w.owner, [])).toMatchObject({ error: "VALIDATION_ERROR" });
    const tooMany = Array.from({ length: MAX_FINGERPRINT_PAGES + 1 }, (_, i) => `p${i}`);
    expect(await getPageFingerprints(prisma, w.workspaceId, w.owner, tooMany)).toMatchObject({ error: "VALIDATION_ERROR" });
  });
});
