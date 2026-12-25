/**
 * Shared pieces of the live-document tests (spec 079, task 10): a clock and a
 * scheduler the test moves by hand, a seeded page, deps for the registry, and
 * a client-side copy of the document whose edits are captured as updates.
 *
 * Not a test file (vitest only runs `*.test.ts`).
 */
import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";
import * as Y from "yjs";
import { Y_FRAGMENT, applyServerOp, normalizeBlock } from "@axon/page-doc";
import { prisma } from "../../../../__tests__/setup.js";
import { whenLiveWorkSettled, type LiveDeps, type LiveLogger } from "../registry.js";

export const sfx = (): string => Math.random().toString(36).slice(2, 10);

// ─── Time ────────────────────────────────────────────────────────────────────

type ManualTimer = { at: number; afterMs: number; run: () => void; cancelled: boolean; fired: boolean };

/** A clock and a one-shot scheduler; nothing runs until `advance` reaches it. */
export class ManualTime {
  now = 1_700_000_000_000;
  readonly timers: ManualTimer[] = [];

  readonly schedule = (run: () => void, afterMs: number): (() => void) => {
    const timer: ManualTimer = { at: this.now + afterMs, afterMs, run, cancelled: false, fired: false };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };

  /** Timers waiting to fire, optionally only those asked for with `afterMs`. */
  pending(afterMs?: number): ManualTimer[] {
    return this.timers.filter((t) => !t.cancelled && !t.fired && (afterMs === undefined || t.afterMs === afterMs));
  }

  /** Moves the clock by `ms` without firing anything: a process whose event loop stalled. */
  jump(ms: number): void {
    this.now += ms;
  }

  /** Moves the clock by `ms`, firing every due timer in order and letting the work it starts finish. */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const due = this.pending()
        .filter((t) => t.at <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.now = Math.max(this.now, due.at);
      due.fired = true;
      due.run();
      await whenLiveWorkSettled();
    }
    this.now = end;
    await whenLiveWorkSettled();
  }
}

// ─── Logger ──────────────────────────────────────────────────────────────────

export type LogLine = { level: "warn" | "error"; obj: Record<string, unknown>; msg: string };

export function captureLog(): { log: LiveLogger; lines: LogLine[] } {
  const lines: LogLine[] = [];
  return {
    lines,
    log: {
      warn: (obj, msg) => lines.push({ level: "warn", obj, msg }),
      error: (obj, msg) => lines.push({ level: "error", obj, msg }),
    },
  };
}

// ─── Redis ───────────────────────────────────────────────────────────────────

export function testRedis(): Redis {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL must come from the API test global-setup");
  return new Redis(url);
}

// ─── Seeds ───────────────────────────────────────────────────────────────────

export async function seedWorkspace(label = "ws") {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${label}_${s}`, email: `${label}_${s}@local`, name: `User ${label}`, updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${label}-${s}` } });
  const workspace = await prisma.workspace.create({
    data: { name: `WS ${label}`, slug: `ws-${label}-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  return { user, workspace };
}

export type SeededPage = Awaited<ReturnType<typeof seedPage>>;

/** A page with `texts.length` paragraph rows, positions 0..n-1, canonical content. */
export async function seedPage(texts: string[] = ["one", "two", "three"], ws?: Awaited<ReturnType<typeof seedWorkspace>>) {
  const { user, workspace } = ws ?? (await seedWorkspace());
  const page = await prisma.page.create({ data: { workspaceId: workspace.id, title: "Live", ownerId: user.id } });
  const blockIds: string[] = [];
  for (const [i, text] of texts.entries()) {
    const canonical = normalizeBlock({ id: "x", type: "paragraph", content: text, props: {} });
    const row = await prisma.pageBlock.create({
      data: {
        pageId: page.id,
        type: "paragraph",
        content: canonical.content as object,
        props: {},
        position: i,
        direction: "auto",
        plainText: text,
        createdById: user.id,
      },
    });
    blockIds.push(row.id);
  }
  return { user, workspace, page, blockIds };
}

export async function rowsOf(pageId: string) {
  return prisma.pageBlock.findMany({ where: { pageId }, orderBy: { position: "asc" } });
}

export async function versionOf(pageId: string): Promise<number> {
  return (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).contentVersion;
}

// ─── Deps ────────────────────────────────────────────────────────────────────

export type Emitted = { pageId: string; event: string; payload: unknown };
export type WorkspaceEmitted = { workspaceId: string; event: string; payload: unknown };
export type SocketsEmitted = { pageId: string; socketIds: string[]; event: string; payload: unknown };

export function makeDeps(redis: Redis, time: ManualTime, overrides: Partial<LiveDeps> = {}) {
  const emitted: Emitted[] = [];
  const workspaceEmitted: WorkspaceEmitted[] = [];
  const socketsEmitted: SocketsEmitted[] = [];
  const { log, lines } = captureLog();
  const deps: LiveDeps = {
    prisma,
    redis,
    emitToPage: (pageId, event, payload) => {
      emitted.push({ pageId, event, payload });
    },
    pageUpdated: ({ pageId, workspaceId }) => {
      workspaceEmitted.push({ workspaceId, event: "page:updated", payload: { pageId } });
    },
    emitToSockets: (pageId, socketIds, event, payload) => {
      socketsEmitted.push({ pageId, socketIds, event, payload });
    },
    processId: `proc-${sfx()}`,
    now: () => time.now,
    schedule: time.schedule,
    log,
    ...overrides,
  };
  return { deps, emitted, workspaceEmitted, socketsEmitted, logLines: lines };
}

// ─── Client copies of the document ───────────────────────────────────────────

/** A browser's copy of a live document; every local edit is captured as one update. */
export class ClientDoc {
  readonly doc = new Y.Doc();

  constructor(state: Uint8Array) {
    Y.applyUpdate(this.doc, state);
  }

  get fragment(): Y.XmlFragment {
    return this.doc.getXmlFragment(Y_FRAGMENT);
  }

  /** Runs `edit` and returns the update it produced. */
  capture(edit: () => void): Uint8Array {
    const updates: Uint8Array[] = [];
    const listener = (update: Uint8Array): void => {
      updates.push(update);
    };
    this.doc.on("update", listener);
    try {
      edit();
    } finally {
      this.doc.off("update", listener);
    }
    if (updates.length === 0) throw new Error("the edit produced no update");
    return Y.mergeUpdates(updates);
  }

  element(blockId: string): Y.XmlElement {
    for (const node of this.fragment.toArray()) {
      if (node instanceof Y.XmlElement && node.getAttribute("blockId") === blockId) return node;
    }
    throw new Error(`no top-level element ${blockId}`);
  }

  /** Types `text` at the end of a paragraph's first text node. */
  type(blockId: string, text: string): Uint8Array {
    const element = this.element(blockId);
    return this.capture(() => {
      const first = element.get(0);
      if (first instanceof Y.XmlText) first.insert(first.length, text);
      else element.insert(0, [new Y.XmlText(text)]);
    });
  }

  insertParagraph(index: number, id: string, text: string): Uint8Array {
    return this.insertBlock(index, { id, type: "paragraph", content: text, props: {} });
  }

  insertBlock(index: number, stored: { id: string; type: string; content: unknown; props: unknown }): Uint8Array {
    const block = normalizeBlock(stored);
    return this.capture(() => {
      const result = applyServerOp(this.doc, { op: "insert", index, block }, null);
      if (!result.ok) throw new Error(`insert failed: ${result.reason}`);
    });
  }

  deleteBlock(blockId: string): Uint8Array {
    return this.capture(() => {
      const result = applyServerOp(this.doc, { op: "delete", blockId }, null);
      if (!result.ok) throw new Error(`delete failed: ${result.reason}`);
    });
  }

  setBlockId(index: number, id: string): Uint8Array {
    return this.capture(() => {
      const node = this.fragment.get(index);
      if (!(node instanceof Y.XmlElement)) throw new Error("not an element");
      node.setAttribute("blockId", id);
    });
  }
}

/** A block id of the shape the browser makes. */
export const browserId = (): string => `b_${randomBytes(12).toString("hex")}`;
