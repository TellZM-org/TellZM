/**
 * One budget of filler cells for one request and for one read of one page, on
 * the API's own paths (spec 079 T097 fix round 5, A). Prisma is a fake that
 * holds the rows in memory and records every write, so what is measured is the
 * services' own work.
 *
 * The page of the finding: blocks in the older `{ rows }` form, 1,000 empty
 * cells above 20 empty rows. Each asks for 20,000 fillers; before this round
 * every block got them (40 blocks: 43 MB and 17 s).
 */
import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import type { PrismaClient } from "@prisma/client";
import { docToBlocks, normalizeBlock, type CanonicalBlock, type StoredBlock } from "@axon/page-doc";
import fillerBudgetPlugin from "../../../plugins/filler-budget.plugin.js";
import { toBlockRow } from "../page-block-row.js";
import { createBlocksRaw, projectDocumentBlocks } from "../page-block.service.js";
import { saveDocument } from "../page-document.service.js";
import { recomputeBacklinks } from "../page-backlink.service.js";
import { rowsToDocument } from "../live/projection.js";
import { readPageRowsForLive } from "../live/page-rows.js";

vi.mock("../../entity-snapshot/entity-snapshot.service.js", () => ({ recordSnapshot: vi.fn(async () => undefined) }));

const PAGE = "page_1";

type Row = {
  id: string;
  pageId: string;
  parentBlockId: string | null;
  type: string;
  content: unknown;
  props: unknown;
  position: number;
  direction: string;
  plainText: string;
  createdAt: Date;
  updatedAt: Date;
  createdById: string;
  updatedById: string | null;
};

const hostileContent = () => ({ rows: [Array.from({ length: 1000 }, () => ""), ...Array.from({ length: 20 }, () => [])] });
const evenContent = (cells: number) => ({ rows: Array.from({ length: cells / 50 }, () => Array.from({ length: 50 }, () => "")) });
const rowOf = (id: string, position: number, type: string, content: unknown): Row => ({
  id,
  pageId: PAGE,
  parentBlockId: null,
  type,
  content,
  props: {},
  position,
  direction: "auto",
  plainText: "",
  createdAt: new Date(2026, 0, 1, 0, 0, position),
  updatedAt: new Date(2026, 0, 1, 0, 0, position),
  createdById: "user_1",
  updatedById: null,
});
/** A page of one paragraph and `n` blocks of the finding, as stored before this round reached them. */
const hostilePage = (n: number): Row[] => [
  rowOf("c000000000000000000000000", 0, "paragraph", { type: "paragraph", content: [{ type: "text", text: "Above the tables." }] }),
  ...Array.from({ length: n }, (_, i) => rowOf(`b_${String(i).padStart(24, "0")}`, i + 1, "table", hostileContent())),
];
const evenPage = (n: number): Row[] => [
  rowOf("c000000000000000000000000", 0, "paragraph", { type: "paragraph", content: [{ type: "text", text: "Above the tables." }] }),
  ...Array.from({ length: n }, (_, i) => rowOf(`b_${String(i).padStart(24, "0")}`, i + 1, "table", evenContent(i < 2 ? 21_000 : 1000))),
];

function cellsOf(value: unknown): number {
  let n = 0;
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const { type, content } = node as { type?: unknown; content?: unknown };
    if (type === "tableCell" || type === "tableHeader") n++;
    if (Array.isArray(content)) content.forEach(walk);
  };
  walk(value);
  return n;
}

/** A Prisma that holds one page's rows and records every write to them. */
function fakePrisma(initial: Row[], version = 7) {
  const state = { rows: initial.map((row) => ({ ...row })), version, writes: [] as string[], legacy: [] as string[] };
  const tx = {
    $queryRaw: async () => [{ contentVersion: state.version, deletedAt: null, workspaceId: "ws_1", ownerId: "user_1" }],
    page: {
      findFirst: async (args: { select?: { blocks?: unknown } }) =>
        args.select?.blocks
          ? { workspaceId: "ws_1", contentVersion: state.version, blocks: [...state.rows].sort((a, b) => a.position - b.position) }
          : { id: PAGE, workspaceId: "ws_1", deletedAt: null },
      findMany: async () => [],
      update: async () => ({ contentVersion: ++state.version }),
    },
    pageBlock: {
      findMany: async (args: { where?: { pageId?: unknown } }) => (typeof args.where?.pageId === "string" ? [...state.rows].sort((a, b) => a.position - b.position) : []),
      update: async (args: { where: { id: string }; data: Partial<Row> }) => {
        const row = state.rows.find((r) => r.id === args.where.id)!;
        state.writes.push(`update ${row.id}: ${Object.keys(args.data).sort().join(",")}`);
        Object.assign(row, args.data);
        return row;
      },
      deleteMany: async (args: { where: { id?: { in: string[] } } }) => {
        const ids = new Set(args.where.id?.in ?? state.rows.map((r) => r.id));
        state.writes.push(`delete ${[...ids].join(",")}`);
        state.rows = state.rows.filter((r) => !ids.has(r.id));
        return { count: ids.size };
      },
      createMany: async (args: { data: Array<Partial<Row> & { id: string }> }) => {
        for (const data of args.data) {
          state.writes.push(`create ${data.id}`);
          state.rows.push({ ...rowOf(data.id, data.position ?? 0, data.type ?? "", data.content), ...data } as Row);
        }
        return { count: args.data.length };
      },
      createManyAndReturn: async (args: { data: Array<Partial<Row>> }) =>
        args.data.map((data, i) => {
          const row = { ...rowOf(data.id ?? `new_${state.rows.length + i}`, data.position ?? 0, data.type ?? "", data.content), ...data } as Row;
          state.writes.push(`create ${row.id}`);
          state.rows.push(row);
          return row;
        }),
    },
    pageBlockLegacy: {
      createMany: async (args: { data: Array<{ blockId: string }> }) => {
        state.legacy.push(...args.data.map((d) => d.blockId));
        return { count: args.data.length };
      },
    },
    pageBacklink: { deleteMany: async () => ({ count: 0 }), createMany: async () => ({ count: 0 }), findMany: async () => [] },
    whiteboard: { updateMany: async () => ({ count: 0 }) },
  };
  const prisma = { ...tx, $transaction: async <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
  return { prisma: prisma as unknown as PrismaClient, tx: tx as unknown as Parameters<typeof createBlocksRaw>[0], state };
}

/** The fastest of two runs each, taken in turn: a limit that holds on a busy machine. */
async function timesOf(run: () => Promise<unknown> | unknown, reference: () => Promise<unknown> | unknown): Promise<{ ms: number; base: number }> {
  const best = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  for (let round = 0; round < 2; round++) {
    for (const [i, work] of [run, reference].entries()) {
      const start = performance.now();
      await work();
      best[i] = Math.min(best[i]!, performance.now() - start);
    }
  }
  return { ms: best[0]!, base: best[1]! };
}

/** The page as the editor holds it after reading these rows: what a client sends back when nothing was changed. */
async function documentOf(prisma: PrismaClient): Promise<{ version: number; blocks: CanonicalBlock[] }> {
  const page = (await readPageRowsForLive(prisma, PAGE))!;
  const { doc, opaque } = rowsToDocument(page.blocks, () => undefined);
  expect(opaque.size).toBe(0);
  return { version: page.contentVersion, blocks: docToBlocks(doc) };
}
const asSaved = (blocks: CanonicalBlock[]) => blocks.map((b) => ({ id: b.id, type: b.type, content: b.content, props: b.props, direction: b.direction }));

describe("one read of one page", { timeout: 180_000 }, () => {
  it.each([40, 400])("%i blocks of the finding: the document gains 40,000 cells, in the time of as many even cells", async (n) => {
    const { prisma } = fakePrisma(hostilePage(n));
    const even = fakePrisma(evenPage(n)).prisma;
    let blocks: CanonicalBlock[] = [];
    const { ms, base } = await timesOf(
      async () => (blocks = (await documentOf(prisma)).blocks),
      () => documentOf(even),
    );
    expect(blocks.reduce((sum, b) => sum + cellsOf(b.content), 0) - n * 1000).toBe(40_000);
    expect(ms, `${Math.round(ms)} ms, as many even cells ${Math.round(base)} ms`).toBeLessThanOrEqual(3 * base + 30);
  });

  it("the backlinks of such a page are read in the time of as many even cells", async () => {
    const hostile = fakePrisma(hostilePage(100)).prisma;
    const even = fakePrisma(evenPage(100).map((row) => ({ ...row, content: row.type === "table" ? evenContent(1000) : row.content }))).prisma;
    const { ms, base } = await timesOf(
      () => recomputeBacklinks(hostile, PAGE),
      () => recomputeBacklinks(even, PAGE),
    );
    expect(ms, `${Math.round(ms)} ms, as many even cells ${Math.round(base)} ms`).toBeLessThanOrEqual(3 * base + 30);
  });
});

describe("a page whose tables are over the budget", { timeout: 180_000 }, () => {
  it("opening it writes nothing", async () => {
    const { prisma, state } = fakePrisma(hostilePage(40));
    const before = JSON.stringify(state.rows);
    const { version, blocks } = await documentOf(prisma);
    const outcome = await projectDocumentBlocks(prisma, PAGE, { expectedVersion: version, blocks, actorId: null });
    expect(outcome).toEqual({ status: "unchanged", version });
    expect(state.writes).toEqual([]);
    expect(JSON.stringify(state.rows)).toBe(before);
  });

  it("a save that changes nothing changes no row and reports no conflict", async () => {
    const { prisma, state } = fakePrisma(hostilePage(40));
    const before = JSON.stringify(state.rows);
    const { version, blocks } = await documentOf(prisma);
    const answer = await saveDocument(prisma, PAGE, { baseVersion: version, blocks: asSaved(blocks) }, "user_1");
    expect(answer).toEqual({ data: { version } });
    expect(state.writes).toEqual([]);
    expect(state.legacy).toEqual([]);
    expect(JSON.stringify(state.rows)).toBe(before);
  });

  it("a save that edits another block writes that block and leaves these rows as they are", async () => {
    const { prisma, state } = fakePrisma(hostilePage(40));
    const tables = JSON.stringify(state.rows.filter((row) => row.type === "table"));
    const { version, blocks } = await documentOf(prisma);
    const edited = asSaved(blocks).map((b) => (b.type === "paragraph" ? { ...b, content: { type: "paragraph", content: [{ type: "text", text: "Edited." }] } } : b));
    const answer = await saveDocument(prisma, PAGE, { baseVersion: version, blocks: edited }, "user_1");
    expect(answer).toEqual({ data: { version: version + 1 } });
    expect(state.writes).toEqual(["update c000000000000000000000000: content,direction,parentBlockId,plainText,position,props,type,updatedById"]);
    expect(state.legacy).toEqual([]);
    expect(JSON.stringify(state.rows.filter((row) => row.type === "table"))).toBe(tables);
    expect(state.rows[0]!.plainText).toBe("Edited.");
  });

  it("a real change to one of these tables is still a change", async () => {
    const { prisma, state } = fakePrisma(hostilePage(40));
    const { version, blocks } = await documentOf(prisma);
    // A text typed into the first cell of the last table, which the read left short.
    const last = blocks[blocks.length - 1]!;
    const typed = structuredClone(last.content) as { content: Array<{ content: Array<{ content: unknown[] }> }> };
    typed.content[0]!.content[0]!.content = [{ type: "paragraph", content: [{ type: "text", text: "typed" }] }];
    const edited = asSaved(blocks).map((b) => (b.id === last.id ? { ...b, content: typed } : b));
    const answer = await saveDocument(prisma, PAGE, { baseVersion: version, blocks: edited }, "user_1");
    expect(answer).toEqual({ data: { version: version + 1 } });
    expect(state.writes.map((w) => w.split(":")[0])).toEqual([`update ${last.id}`]);
    // The row was one from before this format: its original is kept, once.
    expect(state.legacy).toEqual([last.id]);
    expect(state.rows.find((row) => row.id === last.id)!.plainText.trim()).toBe("typed");
    // The row holds the table as the document does (short, 1,000 cells): the page read again is the page as saved.
    expect(cellsOf(state.rows.find((row) => row.id === last.id)!.content)).toBe(1000);
    state.writes.length = 0;
    const again = await documentOf(prisma);
    expect(await projectDocumentBlocks(prisma, PAGE, { expectedVersion: again.version, blocks: again.blocks, actorId: null })).toEqual({ status: "unchanged", version: again.version });
    expect(state.writes).toEqual([]);
  });

  it("the live document's write stores a changed table as the document holds it, so the next pass finds nothing changed", async () => {
    const { prisma, state } = fakePrisma(hostilePage(40));
    const { version, blocks } = await documentOf(prisma);
    // The third table is short in the document (the read's budget went to the first two). A text is typed into it.
    const third = blocks[3]!;
    expect(cellsOf(third.content)).toBe(1000);
    const typed = structuredClone(third.content) as { content: Array<{ content: Array<{ content: unknown[] }> }> };
    typed.content[0]!.content[0]!.content = [{ type: "paragraph", content: [{ type: "text", text: "typed" }] }];
    const edited = blocks.map((b) => (b.id === third.id ? { ...b, content: typed } : b));
    expect(await projectDocumentBlocks(prisma, PAGE, { expectedVersion: version, blocks: edited, actorId: "user_1" })).toMatchObject({
      status: "written",
      version: version + 1,
      created: [],
      updated: [third.id],
      deleted: [],
    });
    expect(state.writes.map((w) => w.split(":")[0])).toEqual([`update ${third.id}`]);
    expect(cellsOf(state.rows.find((row) => row.id === third.id)!.content)).toBe(1000);
    state.writes.length = 0;
    expect(await projectDocumentBlocks(prisma, PAGE, { expectedVersion: version + 1, blocks: edited, actorId: "user_1" })).toEqual({ status: "unchanged", version: version + 1 });
    expect(state.writes).toEqual([]);
  });

  it("a write that changes every one of these tables compares each in the time of its own size, and stores each as the document holds it", async () => {
    const typedInto = (blocks: CanonicalBlock[]) =>
      blocks.map((b) => {
        if (b.type !== "table") return b;
        const content = structuredClone(b.content) as { content: Array<{ content: Array<{ content: unknown[] }> }> };
        content.content[0]!.content[0]!.content = [{ type: "paragraph", content: [{ type: "text", text: "typed" }] }];
        return { ...b, content };
      });
    // The document of each page as a read gives it (of the hostile one: two tables filled, 38 short), with a text typed into every table.
    const shortDocument = async (prisma: PrismaClient) => typedInto((await documentOf(prisma)).blocks);
    const evenRows = () => evenPage(40);
    const hostileBlocks = await shortDocument(fakePrisma(hostilePage(40)).prisma);
    const evenBlocks = await shortDocument(fakePrisma(evenRows()).prisma);
    let stored: Row[] = [];
    const { ms, base } = await timesOf(
      async () => {
        const { prisma, state } = fakePrisma(hostilePage(40));
        expect((await projectDocumentBlocks(prisma, PAGE, { expectedVersion: 7, blocks: hostileBlocks, actorId: "user_1" })).status).toBe("written");
        stored = state.rows;
      },
      async () => {
        const { prisma } = fakePrisma(evenRows());
        await projectDocumentBlocks(prisma, PAGE, { expectedVersion: 7, blocks: evenBlocks, actorId: "user_1" });
      },
    );
    expect(stored.filter((row) => row.type === "table").map((row) => cellsOf(row.content))).toEqual([21_000, 21_000, ...Array.from({ length: 38 }, () => 1000)]);
    expect(ms, `${Math.round(ms)} ms, as many even cells ${Math.round(base)} ms`).toBeLessThanOrEqual(3 * base + 30);
  });

  it("the same rows already stored in the page format, short: neither opening nor saving writes, and none is taken for a row from before", async () => {
    // What a write of these 40 blocks stores: the first two filled, the others short.
    const stored = hostilePage(40);
    const { tx, state: written } = fakePrisma([]);
    await createBlocksRaw(tx, PAGE, stored.map((row) => ({ id: row.id, type: row.type, content: row.content, props: {}, position: row.position, direction: "auto" })), "user_1");
    expect(written.rows.reduce((sum, row) => sum + cellsOf(row.content), 0) - 40 * 1000).toBe(40_000);
    const { prisma, state } = fakePrisma(written.rows);
    const before = JSON.stringify(state.rows);
    const { version, blocks } = await documentOf(prisma);
    expect(await projectDocumentBlocks(prisma, PAGE, { expectedVersion: version, blocks, actorId: null })).toEqual({ status: "unchanged", version });
    expect(await saveDocument(prisma, PAGE, { baseVersion: version, blocks: asSaved(blocks) }, "user_1")).toEqual({ data: { version } });
    expect(state.writes).toEqual([]);
    expect(JSON.stringify(state.rows)).toBe(before);
    // A page whose rows changed order only: positions are written, and no row is copied as "from before".
    const moved = [...asSaved(blocks).slice(1), asSaved(blocks)[0]!];
    expect(await saveDocument(prisma, PAGE, { baseVersion: version, blocks: moved }, "user_1")).toEqual({ data: { version: version + 1 } });
    expect(state.legacy).toEqual([]);
    expect(state.writes.every((w) => w.endsWith(": parentBlockId,position"))).toBe(true);
  });
});

describe("one request", { timeout: 180_000 }, () => {
  it.each([40, 400])("a save of %i new blocks of the finding stores 40,000 fillers, in the time of as many even cells", async (n) => {
    const sent = (rows: Row[]) => rows.map((row) => ({ id: row.id, type: row.type, content: row.content, props: {}, direction: "auto" as const }));
    let stored: Row[] = [];
    const { ms, base } = await timesOf(
      async () => {
        const { prisma, state } = fakePrisma([]);
        expect(await saveDocument(prisma, PAGE, { baseVersion: 7, blocks: sent(hostilePage(n)) }, "user_1")).toEqual({ data: { version: 8 } });
        stored = state.rows;
      },
      async () => {
        const { prisma } = fakePrisma([]);
        await saveDocument(prisma, PAGE, { baseVersion: 7, blocks: sent(evenPage(n)) }, "user_1");
      },
    );
    expect(stored.length).toBe(n + 1);
    expect(stored.reduce((sum, row) => sum + cellsOf(row.content), 0) - n * 1000).toBe(40_000);
    expect(ms, `${Math.round(ms)} ms, as many even cells ${Math.round(base)} ms`).toBeLessThanOrEqual(3 * base + 30);
  });

  it("blocks created together (the assistant's insert, a copy, a restore) share one budget", async () => {
    const { tx, state } = fakePrisma([]);
    await createBlocksRaw(tx, PAGE, hostilePage(40).map((row) => ({ type: row.type, content: row.content, props: {}, position: row.position, direction: "auto" })), "user_1");
    expect(state.rows.reduce((sum, row) => sum + cellsOf(row.content), 0) - 40 * 1000).toBe(40_000);
  });

  it("everything one HTTP request normalises pays from one budget, whichever service does it and across its awaits; the next request has its own", async () => {
    const app = Fastify();
    await app.register(fillerBudgetPlugin);
    app.post("/rows", async (request) => {
      let cells = 0;
      for (const block of request.body as StoredBlock[]) {
        // One block at a time, with a turn of the event loop between, as the per-operation services work.
        await new Promise((resolve) => setImmediate(resolve));
        cells += cellsOf(toBlockRow(block).content);
      }
      return { cells };
    });
    const body = hostilePage(40).filter((row) => row.type === "table").map((row) => ({ id: row.id, type: row.type, content: row.content, props: {} }));
    const answers = await Promise.all([app.inject({ method: "POST", url: "/rows", payload: body }), app.inject({ method: "POST", url: "/rows", payload: body })]);
    for (const answer of answers) expect((answer.json() as { cells: number }).cells - 40 * 1000).toBe(40_000);
    await app.close();
    // Outside a request there is no budget in hand: a block alone has its own.
    expect(cellsOf(normalizeBlock(body[0]!).content)).toBe(21_000);
  });
});
