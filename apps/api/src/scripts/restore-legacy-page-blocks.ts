/**
 * The way back to the previous page editor (spec 079, T057; research.md R-C4,
 * R-C5; runbook docs/runbooks/pages-single-document-rollback.md).
 *
 *   npx tsx apps/api/src/scripts/restore-legacy-page-blocks.ts --dry-run | --apply [--page <id>] [--released-at <ISO time>]
 *
 * Run after the previous API and web are deployed again. For every page, from
 * what the conversion and the per-row writers kept in `PageBlockLegacy`:
 *  - a row with a whole kept original (and created before the release) gets
 *    its original `type`, `content`, `props`, `position`, `direction`,
 *    `parentBlockId`, `plainText` and `updatedAt` back;
 *  - a row with a "moved" marker gets its `position`, `parentBlockId` and
 *    `plainText` back;
 *  - a row a split created ("split" marker) is deleted when the row it was
 *    split from is restored (that row holds the whole paragraph again); when
 *    that row was deleted since, the part is kept like a row created since;
 *  - a row created after the release (`createdAt` later than the release time)
 *    is kept and, when it is a text block the previous editor cannot read, it
 *    becomes a plain-text paragraph `{ text }` (islands, images and dividers
 *    are read as they are and stay untouched). A kept original of such a row
 *    is not restored;
 *  - a row deleted after the conversion stays deleted;
 *  - rows that were not restored keep their place among those that were: a
 *    row's position is kept when it already sorts between its restored
 *    neighbours, otherwise it is given one between them. A parent that no
 *    longer exists is cleared;
 *  - the page's `PageCollabState` is deleted, and so are all its kept
 *    originals (used or not), so a later conversion and a second way back
 *    never restore stale content.
 *
 * Every page and row keeps its `updatedAt` (the restore is not an edit; a
 * restored row gets the one of its original). One transaction per page, with
 * the page's live fence held (a page open live on a process of the new API is
 * skipped and listed), the page row locked and its `contentVersion` compared
 * with the one read (a write meanwhile skips the page), and every row read back
 * and compared before the commit. Stopped anywhere, a page is untouched or
 * fully restored; a re-run finishes the job and then changes nothing.
 *
 * `--dry-run` plans every page and writes nothing (no row, no Redis key); it
 * prints the counts `--apply` would. Output: stderr names the database, Redis
 * and the release time first, then one line per page; stdout a JSON summary
 * and a closing line. Ids, counts and check names only; an error is reported
 * by its class. Exit 1 when a page failed or met an error, 2 when refused
 * before reading anything, 0 otherwise (skipped pages: run again).
 *
 * The release time is the moment the new code started writing. Default: when
 * the migration `20261215100000_pages_single_document` finished (recorded by
 * Prisma); `--released-at` gives it explicitly (the API deployment's time).
 *
 * This is the one writer allowed to store rows the canonical format does not
 * hold: it puts back what the previous editor wrote. It writes `PageBlock`
 * directly for that reason (the writers guard names it).
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient, type PageBlock } from "@prisma/client";
import { Redis } from "ioredis";
import { TEXT_BLOCK_TYPES, blockPlainText, deepEqual, isCanonical } from "@axon/page-doc";
import { BLOCK_LOAD_ORDER } from "../services/page/block-order.js";
import { bumpContentVersion } from "../services/page/page-block-row.js";
import { errorClass } from "../services/page/live/projection.js";
import { acquireFence, releaseFence, renewFence, type FenceOptions } from "../services/page/live/fence.js";
import { describeTarget, refuseUnsafeTarget } from "./convert-page-blocks.js";

/** The migration of spec 079: when it finished is the default release time. */
export const RELEASE_MIGRATION = "20261215100000_pages_single_document";

// ─── Results ─────────────────────────────────────────────────────────────────

export type RestoreMode = "dry-run" | "apply";
export type RestoreSkip = "live" | "changed" | "missing" | "error";
export type RestoreFailure = { blockId: string; check: "kept_original" | "verify"; detail: string };

export type PageRestoreResult = {
  pageId: string;
  /** restored / unchanged (nothing to do) / would_restore (dry run) / failed (a check) / skipped (see `skipped`). */
  status: "restored" | "unchanged" | "would_restore" | "failed" | "skipped";
  skipped: RestoreSkip | null;
  /** The class of the error when `skipped` is "error"; never its message. */
  error: string | null;
  /** Rows of the page before the restore. */
  rows: number;
  /** Rows given their whole kept original back. */
  restored: number;
  /** Rows given back their position, parent and search text ("moved" markers). */
  moved: number;
  /** Rows a split created, deleted because the row they came from is restored. */
  removed: number;
  /** Rows created since the release (or split parts left behind) rewritten as plain-text paragraphs. */
  rewritten: number;
  /** Rows not restored whose position changed to keep their place among the restored ones. */
  placed: number;
  /** Rows whose parent no longer exists: their parent is cleared. */
  unparented: number;
  /** Restored rows whose original names an editor who no longer exists: the editor is cleared. */
  editorsCleared: number;
  /** Rows with a kept original that were written since in the previous format (previous code, version restore): kept. */
  keptNewer: number;
  /**
   * Their ids (round 2, M2): their originals are deleted with the page's others and can be read back only from the
   * dump taken before the way back (runbook). Keeping those rows would make a later conversion keep the stale first
   * copy (`skipDuplicates`) and a second way back restore it over the row (checked by a probe).
   */
  keptNewerIds: string[];
  /** Kept originals of rows created after the release: not restored. */
  keptAsCreated: number;
  /** Kept originals of rows deleted since. */
  keptOfDeleted: number;
  /** Kept originals deleted (all of the page's). */
  keptOriginalsRemoved: number;
  collabStateCleared: boolean;
  failures: RestoreFailure[];
};

export type RestoreOptions = {
  /** Rows created after this are "created since". */
  releasedAt: Date;
  /** Apply: hold the page's live fence while restoring it (the command line always passes it). */
  fence?: { redis: Redis; processId: string };
  /** Test hook, called after each step of an apply ("read", "planned", "locked", "bumped", "row:<n>", "deleted", "cleared", "verified", "fence"). */
  onStep?: (step: string) => void | Promise<void>;
};

function emptyResult(pageId: string): PageRestoreResult {
  return {
    pageId,
    status: "unchanged",
    skipped: null,
    error: null,
    rows: 0,
    restored: 0,
    moved: 0,
    removed: 0,
    rewritten: 0,
    placed: 0,
    unparented: 0,
    editorsCleared: 0,
    keptNewer: 0,
    keptNewerIds: [],
    keptAsCreated: 0,
    keptOfDeleted: 0,
    keptOriginalsRemoved: 0,
    collabStateCleared: false,
    failures: [],
  };
}

// ─── Kept originals ──────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The columns a restore writes. `content`/`props` are JSON values (null allowed). */
type Columns = {
  type: string;
  content: unknown;
  props: unknown;
  position: number;
  direction: string;
  parentBlockId: string | null;
  plainText: string;
  updatedById: string | null;
  updatedAt: Date;
};

type Kept =
  | { kind: "copy"; createdAt: Date; columns: Columns }
  | { kind: "moved"; position: number; parentBlockId: string | null; plainText: string }
  | { kind: "split"; splitFrom: string; part: number };

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isoDate(value: unknown): Date | null {
  if (typeof value !== "string" || !ISO.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const isParent = (value: unknown): value is string | null => value === null || (typeof value === "string" && value !== "");

/**
 * A kept original as the conversion and the per-row writers write it
 * (`saveOriginalRows`, `saveMoveMarkers`, `saveSplitMarkers`), or null when it
 * is not one of those: the page is then left as it is and listed.
 */
function readKept(blockId: string, pageId: string, row: unknown): Kept | null {
  if (!isRec(row)) return null;
  if (row["conversion"] === "split") {
    const { splitFrom, part } = row;
    return typeof splitFrom === "string" && splitFrom !== "" && typeof part === "number" && Number.isInteger(part) && part > 0
      ? { kind: "split", splitFrom, part }
      : null;
  }
  if (row["conversion"] === "moved") {
    const { position, parentBlockId, plainText } = row;
    return typeof position === "number" && Number.isFinite(position) && isParent(parentBlockId) && typeof plainText === "string"
      ? { kind: "moved", position, parentBlockId, plainText }
      : null;
  }
  if ("conversion" in row) return null;
  const createdAt = isoDate(row["createdAt"]);
  const updatedAt = isoDate(row["updatedAt"]);
  const { id, type, position, direction, parentBlockId, plainText, updatedById } = row;
  const whole =
    id === blockId &&
    row["pageId"] === pageId &&
    typeof type === "string" &&
    typeof position === "number" &&
    Number.isFinite(position) &&
    typeof direction === "string" &&
    isParent(parentBlockId) &&
    typeof plainText === "string" &&
    (updatedById === null || typeof updatedById === "string") &&
    "content" in row &&
    "props" in row &&
    createdAt !== null &&
    updatedAt !== null;
  if (!whole) return null;
  return {
    kind: "copy",
    createdAt,
    columns: { type, content: row["content"], props: row["props"], position, direction, parentBlockId, plainText, updatedById, updatedAt },
  };
}

// ─── Planning ────────────────────────────────────────────────────────────────

const TEXT_TYPES: ReadonlySet<string> = new Set(TEXT_BLOCK_TYPES);
/** Text block types the previous editor reads in the canonical form: an image's settings, a divider's nothing. */
const READ_AS_STORED: ReadonlySet<string> = new Set(["image", "divider"]);

function columnsOf(row: PageBlock): Columns {
  return {
    type: row.type,
    content: row.content,
    props: row.props,
    position: row.position,
    direction: row.direction,
    parentBlockId: row.parentBlockId,
    plainText: row.plainText,
    updatedById: row.updatedById,
    updatedAt: row.updatedAt,
  };
}

function sameColumns(a: Columns, b: Columns): boolean {
  return (
    a.type === b.type &&
    deepEqual(a.content, b.content) &&
    deepEqual(a.props, b.props) &&
    a.position === b.position &&
    a.direction === b.direction &&
    a.parentBlockId === b.parentBlockId &&
    a.plainText === b.plainText &&
    a.updatedById === b.updatedById &&
    a.updatedAt.getTime() === b.updatedAt.getTime()
  );
}

/** Whether a row is in the canonical (new) format: every row the conversion or the new code writes is. */
function inNewFormat(row: PageBlock): boolean {
  return isCanonical({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction });
}

/** A text block of the new format that the previous editor shows blank: it is kept as a plain-text paragraph. */
function unreadableByPreviousEditor(row: PageBlock): boolean {
  if (!TEXT_TYPES.has(row.type) || READ_AS_STORED.has(row.type)) return false;
  return isCanonical({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction });
}

type RowPlan = {
  row: PageBlock;
  /** restore = whole original; moved = marker; float = kept, placed among the others; delete = a split part. */
  action: "restore" | "moved" | "float" | "delete";
  rewrite: boolean;
  target: Columns;
};

type Plan = {
  rows: RowPlan[];
  failures: RestoreFailure[];
  keptAsCreated: number;
  keptOfDeleted: number;
  unparented: number;
  editorsCleared: number;
  keptNewer: number;
  keptNewerIds: string[];
};

class PlanFailure extends Error {
  constructor(readonly failure: RestoreFailure) {
    super(failure.check);
    this.name = "PlanFailure";
  }
}

/** Sort key of a row as every reader orders a page: position, then createdAt, then id. */
type Key = { position: number; createdAt: number; id: string };

function before(a: Key, b: Key): boolean {
  if (a.position !== b.position) return a.position < b.position;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt;
  return a.id < b.id;
}

/**
 * Positions of the rows that are not restored, so each keeps its place among
 * the restored ones (the order people last saw, `current` load order). A row
 * keeps its position when the rows of its stretch (between two restored
 * neighbours) already sort in order between them; otherwise the stretch is
 * spread evenly between them.
 */
function placeFloating(plans: RowPlan[]): void {
  const live = plans.filter((p) => p.action !== "delete");
  const anchors = live.filter((p) => p.action === "restore" || p.action === "moved");
  if (anchors.length === 0) return; // nothing restored: every row keeps its position
  const keyOf = (p: RowPlan): Key => ({ position: p.target.position, createdAt: p.row.createdAt.getTime(), id: p.row.id });
  const sorted = [...anchors].sort((a, b) => (before(keyOf(a), keyOf(b)) ? -1 : before(keyOf(b), keyOf(a)) ? 1 : 0));
  const rank = new Map(sorted.map((p, i) => [p, i]));

  // Stretches of floating rows, by the restored row they follow in the current order (-1: none).
  const stretches = new Map<number, RowPlan[]>();
  let last = -1;
  for (const p of live) {
    if (p.action === "float") {
      const stretch = stretches.get(last) ?? [];
      stretch.push(p);
      stretches.set(last, stretch);
    } else {
      last = rank.get(p) as number;
    }
  }
  for (const [after, rows] of stretches) {
    const lo = after >= 0 ? (sorted[after] as RowPlan) : null;
    const hi = (sorted[after + 1] as RowPlan | undefined) ?? null;
    const keys = [...(lo ? [keyOf(lo)] : []), ...rows.map(keyOf), ...(hi ? [keyOf(hi)] : [])];
    if (keys.every((k, i) => i === 0 || before(keys[i - 1] as Key, k))) continue;
    const k = rows.length;
    rows.forEach((p, j) => {
      let position: number;
      if (lo && hi) position = hi.target.position > lo.target.position ? lo.target.position + ((hi.target.position - lo.target.position) * (j + 1)) / (k + 1) : lo.target.position;
      else if (lo) position = lo.target.position + j + 1;
      else position = (hi as RowPlan).target.position - (k - j);
      p.target = { ...p.target, position };
    });
  }
}

function planPage(
  rows: PageBlock[],
  kept: Map<string, Kept>,
  releasedAt: Date,
  outsideParents: ReadonlySet<string>,
  knownUsers: ReadonlySet<string>,
): Plan {
  const failures: RestoreFailure[] = [];
  const release = releasedAt.getTime();
  const byId = new Map(rows.map((r) => [r.id, r]));
  let keptAsCreated = 0;
  let keptNewer = 0;
  const keptNewerIds: string[] = [];

  // 1. What each row is, before splits are decided.
  const plans: RowPlan[] = rows.map((row) => {
    const k = kept.get(row.id);
    const createdSince = row.createdAt.getTime() > release;
    if (k && k.kind !== "split" && createdSince) keptAsCreated += 1;
    // A row with a whole original that is no longer in the new format was written since by the previous code (the
    // way back's window, a re-run after a "changed" page) or by a version restore: that is the newer content, and the
    // previous editor reads it. It is kept, never overwritten by the original (fix round 1, C2).
    if (k?.kind === "copy" && !createdSince && !inNewFormat(row)) {
      keptNewer += 1;
      keptNewerIds.push(row.id);
      return { row, action: "float", rewrite: false, target: columnsOf(row) };
    }
    if (k?.kind === "copy" && !createdSince) return { row, action: "restore", rewrite: false, target: { ...k.columns } };
    // Any row not given back its whole original that the previous editor would show blank is rewritten, whatever
    // its creation time: a release time given too late (or rows the new code wrote before it) must not leave blank
    // blocks (fix round 1, C3). A row the previous code wrote is never canonical text, so this only meets rows of
    // the new code.
    if (k?.kind === "moved" && !createdSince) {
      return {
        row,
        action: "moved",
        rewrite: unreadableByPreviousEditor(row),
        target: { ...columnsOf(row), position: k.position, parentBlockId: k.parentBlockId, plainText: k.plainText },
      };
    }
    return { row, action: "float", rewrite: unreadableByPreviousEditor(row), target: columnsOf(row) };
  });
  const planById = new Map(plans.map((p) => [p.row.id, p]));

  // 2. A split part goes when the row it came from is restored whole; otherwise it stays, as text the previous editor reads.
  for (const p of plans) {
    const k = kept.get(p.row.id);
    if (k?.kind !== "split") continue;
    if (planById.get(k.splitFrom)?.action === "restore") {
      p.action = "delete";
      p.rewrite = false;
    } else {
      p.rewrite = unreadableByPreviousEditor(p.row);
    }
  }

  // 3. Rewrites: a plain-text paragraph of the row's text.
  for (const p of plans) {
    if (!p.rewrite) continue;
    const text = blockPlainText({ id: p.row.id, type: p.row.type, content: p.row.content, props: p.row.props, direction: p.row.direction });
    p.target = { ...p.target, type: "paragraph", content: { text }, props: {}, plainText: text };
  }

  // 4. Parents: one that will not exist (gone, or a split part being deleted) is cleared.
  const deleted = new Set(plans.filter((p) => p.action === "delete").map((p) => p.row.id));
  let unparented = 0;
  for (const p of plans) {
    if (p.action === "delete") continue;
    const parent = p.target.parentBlockId;
    if (parent === null) continue;
    const exists = (byId.has(parent) && !deleted.has(parent)) || outsideParents.has(parent);
    if (!exists || parent === p.row.id) {
      p.target = { ...p.target, parentBlockId: null };
      unparented += 1;
    }
  }

  // 5. The editor named by an original who no longer exists is cleared (the column is a foreign key; fix round 1, I3).
  let editorsCleared = 0;
  for (const p of plans) {
    if (p.action !== "restore") continue;
    const editor = p.target.updatedById;
    if (editor !== null && editor !== p.row.updatedById && !knownUsers.has(editor)) {
      p.target = { ...p.target, updatedById: null };
      editorsCleared += 1;
    }
  }

  // 6. Positions of the rows not restored.
  placeFloating(plans);

  // Kept originals of rows that are no longer on the page.
  let keptOfDeleted = 0;
  for (const blockId of kept.keys()) if (!byId.has(blockId)) keptOfDeleted += 1;

  return { rows: plans, failures, keptAsCreated, keptOfDeleted, unparented, editorsCleared, keptNewer, keptNewerIds };
}

// ─── One page ────────────────────────────────────────────────────────────────

class SkipPage extends Error {
  constructor(readonly reason: RestoreSkip) {
    super(reason);
    this.name = "SkipPage";
  }
}

class VerifyFailure extends Error {
  constructor(readonly failures: RestoreFailure[]) {
    super("verify");
    this.name = "VerifyFailure";
  }
}

const TRANSACTION_TIMEOUT_MS = 120_000;
const FENCE_RENEW_EVERY_ROWS = 50;

function fenceOptions(): FenceOptions {
  return {
    schedule: (run, afterMs) => {
      const timer = setTimeout(run, afterMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
  };
}

/** Renews the page's fence to a full lease, or stops the page (taken: open live; no answer: an error). */
async function keepFence(fence: { redis: Redis; processId: string }, pageId: string): Promise<void> {
  const answer = await renewFence(fence.redis, pageId, fence.processId, fenceOptions());
  if (answer === "lost") throw new SkipPage("live");
  if (answer === "error") throw new Error("fence unavailable");
}

function json(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null || value === undefined ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}

/**
 * Plans and (apply) restores one page; see the file comment. Never throws for
 * a page: a failed check, a skip and an error are in the result (an error by
 * its class only).
 */
export async function restorePage(prisma: PrismaClient, pageId: string, mode: RestoreMode, opts: RestoreOptions): Promise<PageRestoreResult> {
  const result = emptyResult(pageId);
  const step = async (name: string) => {
    if (opts.onStep) await opts.onStep(name);
  };
  const fence = mode === "apply" ? opts.fence : undefined;
  let fenceTaken = false;
  try {
    if (fence) {
      const got = await acquireFence(fence.redis, pageId, fence.processId, fenceOptions());
      if (got === "error") throw new Error("fence unavailable");
      if (got === "held") throw new SkipPage("live");
      fenceTaken = true;
    }

    const page = await prisma.page.findUnique({ where: { id: pageId }, select: { contentVersion: true } });
    if (!page) throw new SkipPage("missing");
    const rows = await prisma.pageBlock.findMany({ where: { pageId }, orderBy: BLOCK_LOAD_ORDER });
    const legacy = await prisma.pageBlockLegacy.findMany({ where: { pageId }, select: { blockId: true, row: true } });
    const collab = await prisma.pageCollabState.count({ where: { pageId } });
    result.rows = rows.length;
    await step("read");

    const kept = new Map<string, Kept>();
    for (const entry of legacy) {
      const k = readKept(entry.blockId, pageId, entry.row);
      if (k) kept.set(entry.blockId, k);
      else result.failures.push({ blockId: entry.blockId, check: "kept_original", detail: "a kept original in no shape the conversion writes" });
    }
    if (result.failures.length > 0) {
      result.status = "failed";
      return result;
    }
    // Parents named by originals that are rows of another page (older data): they still exist, so they are kept.
    const onPage = new Set(rows.map((r) => r.id));
    const named = [...kept.values()].flatMap((k) => (k.kind === "copy" ? [k.columns.parentBlockId] : k.kind === "moved" ? [k.parentBlockId] : []));
    const elsewhere = named.filter((id): id is string => id !== null && !onPage.has(id));
    const outside = elsewhere.length === 0 ? [] : await prisma.pageBlock.findMany({ where: { id: { in: elsewhere } }, select: { id: true } });
    // Editors named by originals that no longer exist (a deleted user): the restore clears them (I3).
    const editors = [...new Set([...kept.values()].flatMap((k) => (k.kind === "copy" && k.columns.updatedById !== null ? [k.columns.updatedById] : [])))];
    const users = editors.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: editors } }, select: { id: true } });
    const plan = planPage(rows, kept, opts.releasedAt, new Set(outside.map((r) => r.id)), new Set([...users.map((u) => u.id), ...rows.flatMap((r) => (r.updatedById ? [r.updatedById] : []))]));
    result.failures = plan.failures;
    result.keptAsCreated = plan.keptAsCreated;
    result.keptOfDeleted = plan.keptOfDeleted;
    result.unparented = plan.unparented;
    result.editorsCleared = plan.editorsCleared;
    result.keptNewer = plan.keptNewer;
    result.keptNewerIds = plan.keptNewerIds;
    result.keptOriginalsRemoved = legacy.length;
    result.collabStateCleared = collab > 0;
    const writes = plan.rows.filter((p) => p.action !== "delete" && !sameColumns(p.target, columnsOf(p.row)));
    const deletes = plan.rows.filter((p) => p.action === "delete");
    for (const p of plan.rows) {
      if (p.action === "restore") result.restored += 1;
      else if (p.action === "moved") result.moved += 1;
      else if (p.action === "delete") result.removed += 1;
      if (p.rewrite) result.rewritten += 1;
      if (p.action === "float" && p.target.position !== p.row.position) result.placed += 1;
    }
    await step("planned");

    if (result.failures.length > 0) {
      result.status = "failed";
      return result;
    }
    if (writes.length === 0 && deletes.length === 0 && legacy.length === 0 && collab === 0) {
      result.status = "unchanged";
      return result;
    }
    if (mode === "dry-run") {
      result.status = "would_restore";
      return result;
    }

    await prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ contentVersion: number; updatedAt: Date }>>`
          SELECT "contentVersion", "updatedAt" FROM "Page" WHERE "id" = ${pageId} FOR UPDATE`;
        if (!locked[0]) throw new SkipPage("missing");
        // Every writer bumps the version under this lock: a moved version is a write since the read.
        if (locked[0].contentVersion !== page.contentVersion) throw new SkipPage("changed");
        // The previous code writes rows without moving contentVersion: the rows themselves are locked and compared
        // with the read the plan was made from (fix round 1, C2). Any difference leaves the page for the re-run.
        await tx.$queryRaw`SELECT "id" FROM "PageBlock" WHERE "pageId" = ${pageId} FOR UPDATE`;
        const now = await tx.pageBlock.findMany({ where: { pageId }, orderBy: BLOCK_LOAD_ORDER });
        if (!sameRows(rows, now)) throw new SkipPage("changed");
        await step("locked");
        if (writes.length > 0 || deletes.length > 0) {
          await bumpContentVersion(tx, pageId);
          // The restore is not an edit: the page keeps the time it was last edited.
          await tx.page.update({ where: { id: pageId }, data: { updatedAt: locked[0].updatedAt }, select: { id: true } });
        }
        await step("bumped");

        // Rows first (no surviving row names a row about to be deleted as its parent), then the deletes.
        let written = 0;
        for (const p of writes) {
          const t = p.target;
          await tx.pageBlock.update({
            where: { id: p.row.id, pageId },
            data: {
              type: t.type,
              content: json(t.content),
              props: json(t.props),
              position: t.position,
              direction: t.direction,
              parentBlockId: t.parentBlockId,
              plainText: t.plainText,
              updatedById: t.updatedById,
              updatedAt: t.updatedAt,
            },
            select: { id: true },
          });
          written += 1;
          await step(`row:${written}`);
          if (fence && written % FENCE_RENEW_EVERY_ROWS === 0) await keepFence(fence, pageId);
        }
        if (deletes.length > 0) {
          await tx.pageBlock.deleteMany({ where: { pageId, id: { in: deletes.map((p) => p.row.id) } } });
        }
        await step("deleted");
        await tx.pageCollabState.deleteMany({ where: { pageId } });
        await tx.pageBlockLegacy.deleteMany({ where: { pageId } });
        await step("cleared");

        const stored = await tx.pageBlock.findMany({ where: { pageId }, orderBy: BLOCK_LOAD_ORDER });
        const mismatches = verify(plan.rows, stored);
        if ((await tx.pageBlockLegacy.count({ where: { pageId } })) > 0 || (await tx.pageCollabState.count({ where: { pageId } })) > 0) {
          mismatches.push({ blockId: "", check: "verify", detail: "kept originals or a live state remain" });
        }
        if (mismatches.length > 0) throw new VerifyFailure(mismatches);
        await step("verified");
        if (fence) {
          // The commit follows at once: the fence must still be ours (no live document can have opened meanwhile).
          await keepFence(fence, pageId);
          await step("fence");
        }
      },
      { timeout: TRANSACTION_TIMEOUT_MS, maxWait: 10_000 },
    );
    result.status = "restored";
    return result;
  } catch (error) {
    if (error instanceof SkipPage) {
      result.status = "skipped";
      result.skipped = error.reason;
    } else if (error instanceof VerifyFailure) {
      result.status = "failed";
      result.failures = error.failures;
    } else {
      result.status = "skipped";
      result.skipped = "error";
      result.error = error instanceof Prisma.PrismaClientKnownRequestError ? `${errorClass(error)}:${error.code}` : errorClass(error);
    }
    return result;
  } finally {
    if (fenceTaken && fence) await releaseFence(fence.redis, pageId, fence.processId, fenceOptions());
  }
}

/** Two reads of a page's rows are the same: same rows, every column. */
function sameRows(a: PageBlock[], b: PageBlock[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((r, i) => {
    const o = b[i] as PageBlock;
    return (
      r.id === o.id &&
      r.pageId === o.pageId &&
      r.createdById === o.createdById &&
      r.createdAt.getTime() === o.createdAt.getTime() &&
      sameColumns(columnsOf(r), columnsOf(o))
    );
  });
}

/** The rows stored are the rows planned: deleted ones gone, every other with exactly its planned columns. */
function verify(plans: RowPlan[], stored: PageBlock[]): RestoreFailure[] {
  const byId = new Map(stored.map((r) => [r.id, r]));
  const failures: RestoreFailure[] = [];
  const expected = plans.filter((p) => p.action !== "delete");
  if (stored.length !== expected.length) failures.push({ blockId: "", check: "verify", detail: `${stored.length} rows stored, ${expected.length} planned` });
  for (const p of expected) {
    const row = byId.get(p.row.id);
    if (!row || !sameColumns(columnsOf(row), p.target)) failures.push({ blockId: p.row.id, check: "verify", detail: "the row was not stored as planned" });
  }
  return failures;
}

// ─── Every page ──────────────────────────────────────────────────────────────

export type RestoreSummary = {
  mode: RestoreMode;
  releasedAt: string;
  pages: number;
  pagesRestored: number;
  pagesWouldRestore: number;
  pagesUnchanged: number;
  pagesFailed: number;
  pagesSkipped: number;
  /** Pages skipped because they were open live or written meanwhile: run again. */
  rerunLater: number;
  rows: number;
  restored: number;
  moved: number;
  removed: number;
  rewritten: number;
  placed: number;
  unparented: number;
  editorsCleared: number;
  keptNewer: number;
  keptAsCreated: number;
  keptOfDeleted: number;
  keptOriginalsRemoved: number;
  collabStatesCleared: number;
  /** Live states still stored after the run (apply: should be 0 unless pages were skipped). */
  collabStatesLeft: number;
  /** Rows whose original was not put back because the previous code wrote them since (ids only; M2). */
  keptNewerRows: Array<{ pageId: string; blockId: string }>;
  failures: Array<{ pageId: string } & RestoreFailure>;
  skipped: Array<{ pageId: string; reason: RestoreSkip }>;
  errors: Array<{ pageId: string; error: string }>;
  durationMs: number;
};

const COUNTED = ["rows", "restored", "moved", "removed", "rewritten", "placed", "unparented", "editorsCleared", "keptNewer", "keptAsCreated", "keptOfDeleted", "keptOriginalsRemoved"] as const;

export async function runRestore(
  prisma: PrismaClient,
  redis: Redis | null,
  opts: {
    mode: RestoreMode;
    releasedAt: Date;
    pageId?: string;
    processId?: string;
    onStep?: RestoreOptions["onStep"];
    /** Called after each page (progress); receives no content. */
    onPage?: (result: PageRestoreResult, done: number, total: number) => void;
  },
): Promise<RestoreSummary> {
  const started = Date.now();
  if (opts.mode === "apply" && !redis) throw new Error("--apply needs Redis: the live fence of each page is taken while it is restored");
  const processId = opts.processId ?? `restore-legacy-page-blocks:${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const pageIds = opts.pageId ? [opts.pageId] : (await prisma.page.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((p) => p.id);
  const summary: RestoreSummary = {
    mode: opts.mode,
    releasedAt: opts.releasedAt.toISOString(),
    pages: pageIds.length,
    pagesRestored: 0,
    pagesWouldRestore: 0,
    pagesUnchanged: 0,
    pagesFailed: 0,
    pagesSkipped: 0,
    rerunLater: 0,
    rows: 0,
    restored: 0,
    moved: 0,
    removed: 0,
    rewritten: 0,
    placed: 0,
    unparented: 0,
    editorsCleared: 0,
    keptNewer: 0,
    keptAsCreated: 0,
    keptOfDeleted: 0,
    keptOriginalsRemoved: 0,
    collabStatesCleared: 0,
    collabStatesLeft: 0,
    keptNewerRows: [],
    failures: [],
    skipped: [],
    errors: [],
    durationMs: 0,
  };
  for (const [index, pageId] of pageIds.entries()) {
    const result = await restorePage(prisma, pageId, opts.mode, {
      releasedAt: opts.releasedAt,
      ...(opts.onStep ? { onStep: opts.onStep } : {}),
      ...(opts.mode === "apply" && redis ? { fence: { redis, processId } } : {}),
    });
    summary.rows += result.rows;
    // What a page that was not restored would have changed is not counted: the dry run counts what the apply does.
    if (result.status === "restored" || result.status === "would_restore") {
      for (const key of COUNTED) if (key !== "rows") summary[key] += result[key];
      if (result.collabStateCleared) summary.collabStatesCleared += 1;
      for (const blockId of result.keptNewerIds) summary.keptNewerRows.push({ pageId, blockId });
    }
    for (const f of result.failures) summary.failures.push({ pageId, ...f });
    switch (result.status) {
      case "restored":
        summary.pagesRestored += 1;
        break;
      case "would_restore":
        summary.pagesWouldRestore += 1;
        break;
      case "unchanged":
        summary.pagesUnchanged += 1;
        break;
      case "failed":
        summary.pagesFailed += 1;
        break;
      case "skipped":
        if (result.skipped === "error") {
          summary.errors.push({ pageId, error: result.error ?? "Error" });
        } else if (result.skipped) {
          summary.pagesSkipped += 1;
          summary.skipped.push({ pageId, reason: result.skipped });
          if (result.skipped === "live" || result.skipped === "changed") summary.rerunLater += 1;
        }
        break;
    }
    opts.onPage?.(result, index + 1, pageIds.length);
  }
  summary.collabStatesLeft = await prisma.pageCollabState.count(opts.pageId ? { where: { pageId: opts.pageId } } : undefined);
  summary.durationMs = Date.now() - started;
  return summary;
}

/** 1 when a page failed a check or met an error; skipped pages (run again) do not fail the run. */
export function exitCodeOfRestore(summary: RestoreSummary): number {
  return summary.failures.length > 0 || summary.errors.length > 0 ? 1 : 0;
}

/** The JSON summary and a closing line: ids and counts only. */
export function formatRestoreSummary(summary: RestoreSummary): string {
  const pages =
    `pages ${summary.pages}: restored ${summary.pagesRestored + summary.pagesWouldRestore}${summary.mode === "dry-run" ? " (would)" : ""}, ` +
    `unchanged ${summary.pagesUnchanged}, failed ${summary.pagesFailed}, skipped ${summary.pagesSkipped} (rerun later ${summary.rerunLater}), errors ${summary.errors.length}`;
  const rows =
    `rows ${summary.rows}: restored ${summary.restored}, moved back ${summary.moved}, split parts removed ${summary.removed}, ` +
    `rewritten as plain text ${summary.rewritten}, placed ${summary.placed}, parent cleared ${summary.unparented}, editor cleared ${summary.editorsCleared}, written since in the previous format and kept ${summary.keptNewer}; ` +
    `kept originals removed ${summary.keptOriginalsRemoved} (of rows created since ${summary.keptAsCreated}, of rows deleted since ${summary.keptOfDeleted}); ` +
    `live states cleared ${summary.collabStatesCleared}`;
  return `${JSON.stringify(summary, null, 2)}\n\n${pages}\n${rows}\n`;
}

/** When the migration of spec 079 finished, as Prisma recorded it; null when it is not recorded. */
export async function releaseTimeOf(prisma: PrismaClient): Promise<Date | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ finished_at: Date | null }>>`
      SELECT "finished_at" FROM "_prisma_migrations"
      WHERE "migration_name" = ${RELEASE_MIGRATION} AND "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
      ORDER BY "finished_at" ASC LIMIT 1`;
    return rows[0]?.finished_at ?? null;
  } catch {
    return null;
  }
}

// ─── Command line ────────────────────────────────────────────────────────────

export type RestoreArgs = { mode: RestoreMode; pageId?: string; releasedAt?: Date };

/** `--dry-run` or `--apply`; `--page <id>`; `--released-at <ISO time with a zone>`; each also as `--x=value`. Anything else is refused. */
export function parseRestoreArgs(argv: string[]): RestoreArgs | string {
  let mode: RestoreMode | undefined;
  let pageId: string | undefined;
  let releasedAt: Date | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--dry-run" || arg === "--apply") {
      if (mode !== undefined) return "Pass exactly one of --dry-run or --apply.";
      mode = arg === "--apply" ? "apply" : "dry-run";
    } else if (arg === "--page" || arg.startsWith("--page=")) {
      if (pageId !== undefined) return "Pass --page once.";
      const id = arg === "--page" ? argv[++i] : arg.slice("--page=".length);
      if (!id || id.startsWith("-")) return "--page needs a page id.";
      pageId = id;
    } else if (arg === "--released-at" || arg.startsWith("--released-at=")) {
      if (releasedAt !== undefined) return "Pass --released-at once.";
      const value = arg === "--released-at" ? argv[++i] : arg.slice("--released-at=".length);
      const date = isoDate(value);
      if (!date) return "--released-at needs a time with its zone, e.g. 2026-12-20T03:00:00Z.";
      releasedAt = date;
    } else {
      return "Unknown argument (nothing was read or written).";
    }
  }
  if (mode === undefined) return "Pass exactly one of --dry-run or --apply.";
  return { mode, ...(pageId !== undefined ? { pageId } : {}), ...(releasedAt !== undefined ? { releasedAt } : {}) };
}

/** Told when --apply comes without --released-at. */
export const RELEASED_AT_HELP =
  "--apply needs --released-at=<ISO time with zone>: the time THIS release's API deployment went live " +
  "(see the log of your deployments). Not the migration's " +
  "time: that is the first release's, and a gate run lies between the migration and the deploy. Earlier is safe " +
  "(rows written in between lose their formatting, never their text); later is not. Nothing was read or written.";

const USAGE = "Usage: npx tsx apps/api/src/scripts/restore-legacy-page-blocks.ts --dry-run | --apply [--page <id>] [--released-at <ISO time>]";
const TAG = "[restore-legacy-page-blocks]";

async function main(): Promise<number> {
  const args = parseRestoreArgs(process.argv.slice(2));
  if (typeof args === "string") {
    process.stderr.write(`${args}\n${USAGE}\n`);
    return 2;
  }
  const databaseUrl = process.env["DATABASE_URL"];
  const redisUrl = process.env["REDIS_URL"];
  if (!databaseUrl) {
    process.stderr.write("DATABASE_URL is not set.\n");
    return 2;
  }
  // The fence only protects pages open on a process of the new API when this is the Redis that API uses; no default.
  if (!redisUrl) {
    process.stderr.write("REDIS_URL is not set (the --apply fence needs it, and no default may be used).\n");
    return 2;
  }
  const refused = refuseUnsafeTarget({ mode: args.mode === "apply" ? "apply" : "report", nodeEnv: process.env["NODE_ENV"], databaseUrl });
  if (refused) {
    process.stderr.write(`${refused}\n`);
    return 2;
  }
  // --apply needs the release time given (fix round 1, I1), checked before anything is read or printed (round 2, M4).
  if (args.mode === "apply" && !args.releasedAt) {
    process.stderr.write(`${RELEASED_AT_HELP}\n`);
    return 2;
  }
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const redis = args.mode === "apply" ? new Redis(redisUrl, { maxRetriesPerRequest: 1, commandTimeout: 2_000, connectTimeout: 5_000 }) : null;
  try {
    // The migration's time is that of the FIRST release, and after a way back and a second release it would flatten
    // what was written on the previous code in between: only a dry run may use it to look, and says so.
    const recorded = args.releasedAt ? null : await releaseTimeOf(prisma);
    const releasedAt = args.releasedAt ?? recorded;
    const origin = args.releasedAt ? "given" : `migration ${RELEASE_MIGRATION} finished; a dry run only`;
    process.stderr.write(`${TAG} ${args.mode}: ${describeTarget(databaseUrl, redisUrl)}; released at ${releasedAt ? releasedAt.toISOString() : "(unknown)"} (${origin})\n`);
    if (!releasedAt) {
      process.stderr.write(`The migration ${RELEASE_MIGRATION} is not recorded in this database: pass --released-at.\n`);
      return 2;
    }
    if (args.pageId && (await prisma.page.count({ where: { id: args.pageId } })) === 0) {
      process.stderr.write("No page has that id.\n");
      return 2;
    }
    const summary = await runRestore(prisma, redis, {
      mode: args.mode,
      releasedAt,
      ...(args.pageId ? { pageId: args.pageId } : {}),
      // One line per page, so an interrupted run leaves a record: ids and counts only.
      onPage: (r, done, total) => {
        const outcome = r.status === "skipped" ? `skipped:${r.skipped ?? ""}` : r.status;
        process.stderr.write(
          `${TAG} ${done}/${total} ${r.pageId} ${outcome} rows=${r.rows} restored=${r.restored} moved=${r.moved} removed=${r.removed} rewritten=${r.rewritten} failures=${r.failures.length}` +
            (r.keptNewerIds.length > 0 ? ` keptNewer=${r.keptNewerIds.join(",")}` : "") +
            "\n",
        );
      },
    });
    process.stdout.write(formatRestoreSummary(summary));
    return exitCodeOfRestore(summary);
  } finally {
    await prisma.$disconnect();
    if (redis) redis.disconnect();
  }
}

/** Whether this module is the program being run, also when it is reached through a symbolic link. */
function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isMain()) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${TAG} stopped: ${errorClass(error)}\n`);
      process.exit(1);
    },
  );
}
