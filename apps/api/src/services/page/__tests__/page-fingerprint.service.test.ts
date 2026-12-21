import { describe, it, expect } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  computeFingerprint,
  getPageFingerprints,
  MAX_FINGERPRINT_PAGES,
} from "../page-fingerprint.service.js";

type Page = { id: string; workspaceId: string; title: string; updatedAt: Date; contentVersion: number; deletedAt: Date | null };
type Block = { pageId: string; updatedAt: Date };

function fakePrisma(pages: Page[], blocks: Block[], members = [{ workspaceId: "ws1", userId: "u1" }]) {
  return {
    workspaceMember: {
      findUnique: async ({ where }: { where: { workspaceId_userId: { workspaceId: string; userId: string } } }) =>
        members.find(
          (m) => m.workspaceId === where.workspaceId_userId.workspaceId && m.userId === where.workspaceId_userId.userId,
        ) ?? null,
    },
    page: {
      findMany: async ({ where }: { where: { id: { in: string[] }; workspaceId: string } }) =>
        pages
          .filter((p) => where.id.in.includes(p.id) && p.workspaceId === where.workspaceId && p.deletedAt === null)
          .map(({ id, title, updatedAt, contentVersion }) => ({ id, title, updatedAt, contentVersion })),
    },
    pageBlock: {
      groupBy: async ({ where }: { where: { pageId: { in: string[] } } }) => {
        const out = new Map<string, { pageId: string; _count: { _all: number }; _max: { updatedAt: Date | null } }>();
        for (const b of blocks.filter((x) => where.pageId.in.includes(x.pageId))) {
          const s = out.get(b.pageId) ?? { pageId: b.pageId, _count: { _all: 0 }, _max: { updatedAt: null } };
          s._count._all += 1;
          if (!s._max.updatedAt || b.updatedAt > s._max.updatedAt) s._max.updatedAt = b.updatedAt;
          out.set(b.pageId, s);
        }
        return [...out.values()];
      },
    },
  } as unknown as PrismaClient;
}

const T0 = new Date("2026-10-01T00:00:00Z");
const T1 = new Date("2026-10-02T00:00:00Z");
const T2 = new Date("2026-10-03T00:00:00Z");

function page(id: string, extra: Partial<Page> = {}): Page {
  return { id, workspaceId: "ws1", title: `Title ${id}`, updatedAt: T0, contentVersion: 0, deletedAt: null, ...extra };
}

async function fp(pages: Page[], blocks: Block[], ids = ["p1"]) {
  const r = await getPageFingerprints(fakePrisma(pages, blocks), "ws1", "u1", ids);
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

  it("marks deleted, unknown and other-workspace pages missing without saying which", async () => {
    const items = await fp(
      [page("gone", { deletedAt: T1 }), page("other", { workspaceId: "ws2" })],
      [],
      ["gone", "other", "nope"],
    );
    expect(items).toEqual([
      { pageId: "gone", missing: true },
      { pageId: "other", missing: true },
      { pageId: "nope", missing: true },
    ]);
  });

  it("refuses a caller who is not a member of the workspace", async () => {
    const r = await getPageFingerprints(fakePrisma([page("p1")], []), "ws1", "stranger", ["p1"]);
    expect(r).toMatchObject({ error: "FORBIDDEN" });
  });

  it("refuses an empty list and more than the limit", async () => {
    const prisma = fakePrisma([], []);
    expect(await getPageFingerprints(prisma, "ws1", "u1", [])).toMatchObject({ error: "VALIDATION_ERROR" });
    const tooMany = Array.from({ length: MAX_FINGERPRINT_PAGES + 1 }, (_, i) => `p${i}`);
    expect(await getPageFingerprints(prisma, "ws1", "u1", tooMany)).toMatchObject({ error: "VALIDATION_ERROR" });
  });
});
