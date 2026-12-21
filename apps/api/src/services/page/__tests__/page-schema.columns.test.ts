/**
 * Spec 079 schema columns: the migration `pages_single_document` adds
 * Page.contentVersion, PageBlock.plainText, PageCollabState.epoch and
 * .projectedVersion with constant defaults, and the PageBlockLegacy side table.
 * Real Prisma against the test database that global-setup builds from the
 * committed migration chain, so this proves the migration SQL and the Prisma
 * schema agree.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";

async function seedPage() {
  const suffix = Math.random().toString(36).slice(2, 10);
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${suffix}`, email: `u_${suffix}@local`, name: "Test User", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Test Co", slug: `co-${suffix}` } });
  const workspace = await prisma.workspace.create({
    data: { name: "Test Workspace", slug: `ws-${suffix}`, companyId: company.id, updatedAt: new Date() },
  });
  const page = await prisma.page.create({
    data: { workspaceId: workspace.id, title: "My Page", ownerId: user.id },
  });
  return { user, page };
}

describe("spec 079 schema columns", () => {
  it("a new page starts at contentVersion 0 and a new block at plainText empty", async () => {
    const { user, page } = await seedPage();
    const block = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", position: 1, createdById: user.id },
    });

    const pageRow = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    const blockRow = await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } });
    expect(pageRow.contentVersion).toBe(0);
    expect(blockRow.plainText).toBe("");
  });

  it("a collab state row defaults to an empty epoch and projectedVersion 0", async () => {
    const { page } = await seedPage();
    await prisma.pageCollabState.upsert({
      where: { pageId: page.id },
      create: { pageId: page.id, state: Buffer.from([1, 2, 3]) },
      update: { state: Buffer.from([1, 2, 3]) },
    });

    const row = await prisma.pageCollabState.findUniqueOrThrow({ where: { pageId: page.id } });
    expect(row.epoch).toBe("");
    expect(row.projectedVersion).toBe(0);
  });

  it("PageBlockLegacy keeps a copy of a row, with savedAt filled in", async () => {
    const { page } = await seedPage();
    const copy = { id: "blk_1", type: "paragraph", content: [{ text: "hi" }], props: {}, position: 1 };
    await prisma.pageBlockLegacy.create({ data: { blockId: "blk_1", pageId: page.id, row: copy } });

    const row = await prisma.pageBlockLegacy.findUniqueOrThrow({ where: { blockId: "blk_1" } });
    expect(row.pageId).toBe(page.id);
    expect(row.row).toEqual(copy);
    expect(row.savedAt).toBeInstanceOf(Date);
    expect(await prisma.pageBlockLegacy.findMany({ where: { pageId: page.id } })).toHaveLength(1);
  });
});
