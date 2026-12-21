/**
 * Spec 079, T076 C1: a writer builds each row it is given ONCE, and before its transaction. Building a row is
 * synchronous work proportional to the content; built inside the transaction a slow body held the page's row lock
 * until the transaction expired, and built three or four times it cost three or four times as long.
 *
 * The row builder is wrapped to record each build of the content under test, and the version bump (the first
 * statement of every writer's transaction) to record where the transaction starts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { BatchBlockOperation } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";

const { events } = vi.hoisted(() => ({ events: [] as string[] }));
const MARKER = "build-once-marker";

vi.mock("../page-block-row.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../page-block-row.js")>();
  const mark = (content: unknown): void => {
    if (JSON.stringify(content ?? null).includes(MARKER)) events.push("build");
  };
  return {
    ...actual,
    toBlockRow: vi.fn((...args: Parameters<typeof actual.toBlockRow>) => {
      mark(args[0].content);
      return actual.toBlockRow(...args);
    }),
    buildBlockRow: vi.fn((...args: Parameters<typeof actual.buildBlockRow>) => {
      mark(args[0].content);
      return actual.buildBlockRow(...args);
    }),
    bumpContentVersion: vi.fn((...args: Parameters<typeof actual.bumpContentVersion>) => {
      events.push("bump");
      return actual.bumpContentVersion(...args);
    }),
  };
});

const { batchMutate, insertBlock, insertBlocks, updateBlock } = await import("../page-block.service.js");
const { saveDocument } = await import("../page-document.service.js");

const sfx = (): string => Math.random().toString(36).slice(2, 10);

async function seedPage() {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${s}`, email: `u_${s}@local`, name: "Test User", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Test Co", slug: `co-${s}` } });
  const workspace = await prisma.workspace.create({
    data: { name: "Test Workspace", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  const page = await prisma.page.create({ data: { workspaceId: workspace.id, title: "My Page", ownerId: user.id } });
  return { user, page };
}

function ok<T>(r: { error: string; message: string } | { data: T }): T {
  if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
  return r.data;
}

/** One build of the content, and it comes before the transaction's first statement. */
function expectBuiltOnceBeforeTheTransaction(): void {
  expect(events.filter((e) => e === "build")).toHaveLength(1);
  expect(events.indexOf("build")).toBeLessThan(events.indexOf("bump"));
}

const content = { text: `**${MARKER}** and more` };

beforeEach(() => {
  events.length = 0;
});

describe("each row is built once, before the transaction (T076 C1)", () => {
  it("insertBlock", async () => {
    const { user, page } = await seedPage();
    events.length = 0;
    ok(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content, position: 1, createdById: user.id }));
    expectBuiltOnceBeforeTheTransaction();
  });

  it("insertBlocks", async () => {
    const { user, page } = await seedPage();
    events.length = 0;
    ok(await insertBlocks(prisma, { pageId: page.id, blocks: [{ type: "paragraph", content }], createdById: user.id }));
    expectBuiltOnceBeforeTheTransaction();
  });

  it("updateBlock", async () => {
    const { user, page } = await seedPage();
    const block = ok(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "before", position: 1, createdById: user.id }));
    events.length = 0;
    const updated = ok(await updateBlock(prisma, block.id, { content, updatedById: user.id }));
    expectBuiltOnceBeforeTheTransaction();
    expect(updated.content).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: MARKER, marks: [{ type: "bold" }] }, { type: "text", text: " and more" }],
    });
  });

  it("batchMutate: an insert and an update", async () => {
    const { user, page } = await seedPage();
    const block = ok(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "before", position: 1, createdById: user.id }));
    const operations: BatchBlockOperation[] = [
      { op: "insert", data: { type: "paragraph", content, position: 2 } },
      { op: "update", blockId: block.id, data: { content } },
    ];
    for (const op of operations) {
      events.length = 0;
      ok(await batchMutate(prisma, page.id, [op], user.id));
      expectBuiltOnceBeforeTheTransaction();
    }
  });

  it("saveDocument (PUT /document)", async () => {
    const { user, page } = await seedPage();
    events.length = 0;
    ok(await saveDocument(prisma, page.id, { baseVersion: 0, blocks: [{ id: "b_build_once", type: "paragraph", content, props: {} }] }, user.id));
    expectBuiltOnceBeforeTheTransaction();
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: "b_build_once" } });
    expect(row.plainText).toBe(`${MARKER} and more`);
  });
});
