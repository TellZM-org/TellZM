import { Prisma } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "./block-order.js";
import type { PageBlock, PrismaClient } from "@prisma/client";
import type * as Y from "yjs";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import type { PageBlockDTO, BatchBlockOperation } from "@axon/shared-types";
import { PAGE_WRITE_PENDING } from "@axon/shared-types";
import {
  ISLAND_BLOCK_TYPES,
  OPAQUE_BLOCK_TYPE,
  TEXT_BLOCK_TYPES,
  blockInlineMarkdown,
  deepEqual,
  fillerBudget,
  findTopLevelIndex,
  isCanonical,
  nodeToBlock,
  normalizeBlock,
  oneFillerBudget,
  sharingFillers,
  topLevelBlockIds,
  yDocToDoc,
  type CanonicalBlock,
  type ServerOp,
  type ServerOpResult,
} from "@axon/page-doc";
import { PendingWriteError, currentLiveDeps, liveDocOf, projectNow, type LivePlanner } from "./live/registry.js";
import { routeBlockWrite, type OpaqueRowsWrite } from "./live/server-ops.js";
import { newServerBlockId } from "./live/projection.js";
import { blockTargetRefusal } from "./page-place.js";
import { recordSnapshot } from "../entity-snapshot/entity-snapshot.service.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import {
  BlockContentError,
  buildBlockRow,
  bumpContentVersion,
  storableJson,
  toBlockRow,
  type BlockRowData,
  type UnrecognisedPolicy,
} from "./page-block-row.js";

/**
 * The only module that writes `PageBlock` rows (spec 079, task 7; a guard test
 * fails on any other writer). Every write builds its row with `toBlockRow` and
 * bumps `Page.contentVersion` once, in the same transaction.
 */

function blockToDTO(row: {
  id: string;
  pageId: string;
  parentBlockId: string | null;
  type: string;
  content: unknown;
  props: unknown;
  position: number;
  direction: string;
  createdById: string;
  updatedById: string | null;
  createdAt: Date;
  updatedAt: Date;
}): PageBlockDTO {
  return {
    id: row.id,
    pageId: row.pageId,
    parentBlockId: row.parentBlockId,
    type: row.type as PageBlockDTO["type"],
    content: row.content,
    props: row.props as Record<string, unknown>,
    position: row.position,
    direction: row.direction,
    createdById: row.createdById,
    updatedById: row.updatedById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─── Parent-block rule (spec 078 R5) ────────────────────────

/**
 * Every parentBlockId handed in (body/query — invisible to the URL guard)
 * must name a block of the SAME page. A foreign id used to answer a database
 * FK error, a missing one answered differently, and a cross-page link could
 * be stored. All four shapes get the same answer as a missing block.
 */
async function parentBlockIsOnPage(
  prisma: PrismaClient,
  pageId: string,
  parentBlockIds: Array<string | null | undefined>,
): Promise<boolean> {
  const ids = [...new Set(parentBlockIds.filter((v): v is string => typeof v === "string"))];
  if (ids.length === 0) return true;
  const owned = await prisma.pageBlock.count({ where: { id: { in: ids }, pageId } });
  return owned === ids.length;
}

// ─── Content errors ─────────────────────────────────────────

/** The result a caller-facing function gives for a block the package cannot hold; any other error is not ours. */
function contentErrorResult(error: unknown): { error: "INVALID_BLOCK_CONTENT" | "VALIDATION_ERROR" | typeof PAGE_WRITE_PENDING; message: string } {
  if (error instanceof BlockContentError) return { error: error.code, message: error.message };
  if (error instanceof RichContentError) return { error: "VALIDATION_ERROR", message: error.message };
  // In the live document, not stored yet: one answer for every writer, never a generic error (R-D15).
  if (error instanceof PendingWriteError) return { error: PAGE_WRITE_PENDING, message: error.message };
  throw error;
}

// ─── The assistant's write-back guard (spec 079, T018) ──────

/**
 * Refuses `{text}` written over a block that cannot be one text without losing
 * content (a mention or link with no Markdown spelling, a table, a toggle ...):
 * the assistant read it in the rich form, and writing text back would drop what
 * the text cannot carry.
 */
export class RichContentError extends Error {
  constructor(blockId: string) {
    super(
      `Block ${blockId} holds content that {text} cannot carry (it was read with contentFormat "rich"); writing text would drop it. ` +
        "Pass the rich form (read it with format \"rich\"), or pass replace: true to replace the block with the text.",
    );
    this.name = "RichContentError";
  }
}

/** Content in the assistant's text form: a string, or `{text}` (a check row may add `checked`). */
function isTextForm(content: unknown): boolean {
  if (typeof content === "string") return true;
  if (!isRecord(content) || typeof content["text"] !== "string") return false;
  return Object.keys(content).every((key) => key === "text" || key === "checked");
}

/**
 * Would writing `patch` (text form) over `current` lose content? Also when the
 * patch changes the block's type: the text replaces the content either way.
 */
function losesRichContent(
  current: { id: string; type: string; content: unknown; props: unknown; direction?: string },
  patch: { content?: unknown },
): boolean {
  if (!isTextForm(patch.content)) return false;
  let canonical: CanonicalBlock;
  try {
    canonical = normalizeBlock(current);
  } catch {
    return false;
  }
  if (!TEXT_BLOCK_TYPES.has(canonical.type) || ISLAND_BLOCK_TYPES.has(canonical.type)) return false;
  return blockInlineMarkdown(current) === null;
}

// ─── Pre-images of rows not yet canonical (spec 079 7.4, 10) ─

/** A stored row as the page-doc functions read it. */
function storedBlockOf(row: PageBlock): { id: string; type: string; content: unknown; props: unknown; direction: string } {
  return { id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction };
}

/**
 * Before a writer rewrites the content of rows, the original of every one that
 * is not canonical yet (a row from before spec 079 that the background
 * conversion has not reached) is copied whole into `PageBlockLegacy`, in the
 * writer's transaction. A block already copied keeps its first copy: that is
 * the pre-release content the way back restores. Nothing here deletes copies.
 */
export async function saveLegacyPreImages(tx: Prisma.TransactionClient, rows: PageBlock[]): Promise<void> {
  await saveOriginalRows(tx, rows.filter((row) => !isCanonical(storedBlockOf(row))));
}

/**
 * Copies each row whole into `PageBlockLegacy`, canonical or not, in the
 * caller's transaction; a block already copied keeps its first copy. The
 * conversion of existing pages (spec 079 T051) keeps the original of every row
 * it writes this way: the way back needs every row's position and parent as
 * they were, not only the content of rows in an older shape.
 */
export async function saveOriginalRows(tx: Prisma.TransactionClient, rows: PageBlock[]): Promise<void> {
  if (rows.length === 0) return;
  await tx.pageBlockLegacy.createMany({
    data: rows.map((row) => ({
      blockId: row.id,
      pageId: row.pageId,
      row: {
        id: row.id,
        pageId: row.pageId,
        parentBlockId: row.parentBlockId,
        type: row.type,
        content: row.content,
        props: row.props,
        position: row.position,
        direction: row.direction,
        plainText: row.plainText,
        createdById: row.createdById,
        updatedById: row.updatedById,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
    })),
    skipDuplicates: true,
  });
}

/** A row the conversion created by splitting a paragraph (uploads, or a whole document: spec 079 T053). */
export type SplitMarker = { blockId: string; pageId: string; splitFrom: string; part: number };

/**
 * Records, in `PageBlockLegacy`, each row a split created: keyed by the new
 * row's id, `row` is `{ conversion: "split", splitFrom, part }` (no `id`, so
 * it is never mistaken for a copy of a row). The way back deletes the rows
 * named here and restores `splitFrom` from its own kept original. A marker
 * that already exists is an error: new ids never repeat.
 */
export async function saveSplitMarkers(tx: Prisma.TransactionClient, markers: SplitMarker[]): Promise<void> {
  if (markers.length === 0) return;
  await tx.pageBlockLegacy.createMany({
    data: markers.map((m) => ({
      blockId: m.blockId,
      pageId: m.pageId,
      row: { conversion: "split", splitFrom: m.splitFrom, part: m.part },
    })),
  });
}

/**
 * Records where a canonical row was before the conversion moved it (phase 9
 * fix round 1, I1): `row` is `{ conversion: "moved", position, parentBlockId,
 * plainText }` — not a copy of the row, whose content the conversion does not
 * touch. The way back puts those three columns back. A row that already has a
 * kept original keeps it (the first copy wins), which holds an older position.
 */
export async function saveMoveMarkers(tx: Prisma.TransactionClient, rows: PageBlock[]): Promise<void> {
  if (rows.length === 0) return;
  await tx.pageBlockLegacy.createMany({
    data: rows.map((row) => ({
      blockId: row.id,
      pageId: row.pageId,
      row: { conversion: "moved", position: row.position, parentBlockId: row.parentBlockId, plainText: row.plainText },
    })),
    skipDuplicates: true,
  });
}

// ─── Internals for writers inside a transaction ─────────────
//
// The functions below take the caller's transaction. Each builds rows with
// `toBlockRow` and bumps `Page.contentVersion` once per call, in that
// transaction (`opts.bump: false` when the caller has already bumped this page
// in the same transaction, for the second write of one logical operation).

export type RawBlockInput = {
  /** Kept when given; otherwise the database makes one. */
  id?: string;
  type: string;
  content?: unknown;
  props?: unknown;
  direction?: string;
  position: number;
  /** A row of the page, or the `id` of another block of this same call. */
  parentBlockId?: string | null;
  /** Default: the call's actor. A restore passes the original author. */
  createdById?: string;
  updatedById?: string | null;
  createdAt?: Date;
  /** Default: now. The conversion gives a row it splits off the original row's (fix round 1 of phase 9, I3). */
  updatedAt?: Date;
  /**
   * The row `toBlockRow` built from exactly this block (its type, content, props and direction, with the call's
   * policy), before the transaction: it is used as it is, not built again inside the transaction (T076 C1).
   */
  row?: BlockRowData;
};

export type RawWriteOptions = {
  /** Default `reject`; `keep` for copies of rows that already exist. */
  onUnrecognised?: UnrecognisedPolicy;
  /** Default true. */
  bump?: boolean;
  /** Name the position (in the list given) of a block that is rejected. Default false. */
  indexErrors?: boolean;
};

/**
 * Create rows on a page. Ids, `parentBlockId`, positions and an explicit
 * `direction` (also "auto") are kept as given; a block that names another block
 * of this call as its parent is created in a later INSERT than its parent (one
 * INSERT per depth layer, one in all when no block has a parent in the call).
 * Returns the new rows in the order given. `actorId` is the default author
 * (`null` when every block carries its own `createdById`).
 */
export async function createBlocksRaw(
  tx: Prisma.TransactionClient,
  pageId: string,
  blocks: RawBlockInput[],
  actorId: string | null,
  opts: RawWriteOptions = {},
): Promise<PageBlockDTO[]> {
  if (blocks.length === 0) return [];

  // Every row is built before anything is written: a block that cannot be held fails the call first.
  // Blocks written together share one budget of filler cells.
  const built = oneFillerBudget(() =>
    blocks.map((input, index) => {
      try {
        return { input, index, row: input.row ?? toBlockRow(input, { onUnrecognised: opts.onUnrecognised }) };
      } catch (error) {
        if (opts.indexErrors && error instanceof BlockContentError) throw error.atIndex(index);
        throw error;
      }
    }),
  );

  if (opts.bump !== false) await bumpContentVersion(tx, pageId);

  // One INSERT per depth layer: blocks whose parent is not in this call (or that
  // have none) first, then the blocks whose parent is in the layer before.
  const idsInCall = new Set(blocks.flatMap((b) => (b.id ? [b.id] : [])));
  const created = new Set<string>();
  const out: PageBlockDTO[] = new Array<PageBlockDTO>(blocks.length);
  let remaining = built;
  while (remaining.length > 0) {
    const ready = remaining.filter(
      ({ input }) => !input.parentBlockId || !idsInCall.has(input.parentBlockId) || created.has(input.parentBlockId),
    );
    // Nothing is ready only for a parent cycle: let the database answer it.
    const layer = ready.length > 0 ? ready : remaining;
    const data = layer.map(({ input, row }) => {
      const createdById = input.createdById ?? actorId;
      if (!createdById) throw new Error("createBlocksRaw: a block has no author");
      return {
        ...(input.id ? { id: input.id } : {}),
        pageId,
        parentBlockId: input.parentBlockId ?? null,
        type: row.type,
        content: row.content,
        props: row.props,
        position: input.position,
        direction: row.direction,
        plainText: row.plainText,
        createdById,
        ...(input.updatedById !== undefined ? { updatedById: input.updatedById } : {}),
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
        ...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
      };
    });
    // Rows are paired with their input by array position: PostgreSQL does not
    // document the order of RETURNING (no id generator is available to give
    // every input an id first), so each pair is checked and a mismatch fails
    // the transaction rather than attach a row's id to the wrong block.
    const saved = await tx.pageBlock.createManyAndReturn({ data });
    if (saved.length !== layer.length) {
      throw new Error(`createBlocksRaw: ${saved.length} rows returned for ${layer.length} blocks`);
    }
    layer.forEach(({ index, input, row }, i) => {
      const got = saved[i]!;
      if (
        got.position !== input.position ||
        got.type !== row.type ||
        got.parentBlockId !== (input.parentBlockId ?? null) ||
        got.plainText !== row.plainText ||
        (input.id !== undefined && got.id !== input.id)
      ) {
        throw new Error(`createBlocksRaw: the returned row ${i} does not match its block`);
      }
      out[index] = blockToDTO(got);
    });
    for (const row of saved) created.add(row.id);
    remaining = remaining.filter((item) => !layer.includes(item));
  }
  return out;
}

/** Replace every block of a page: delete them all and create `blocks`. One version bump. */
export async function replacePageBlocksRaw(
  tx: Prisma.TransactionClient,
  pageId: string,
  blocks: RawBlockInput[],
  actorId: string | null,
  opts: RawWriteOptions = {},
): Promise<PageBlockDTO[]> {
  if (opts.bump !== false) await bumpContentVersion(tx, pageId);
  await tx.pageBlock.deleteMany({ where: { pageId } });
  return createBlocksRaw(tx, pageId, blocks, actorId, { ...opts, bump: false });
}

/**
 * A row built before the transaction from a patch merged into `basis`, the stored row as it was read then
 * (T076 C1). The writer uses it when the row it reads under the page lock is still `basis`; otherwise another
 * writer changed the row in between and it is built again from what is stored now.
 */
export type PrebuiltPatchRow = { row: BlockRowData; basis: PageBlock };

export type RawBlockPatch = {
  type?: string;
  content?: unknown;
  /** Replaces the stored props (it is not merged into them). */
  props?: unknown;
  direction?: string;
  parentBlockId?: string | null;
  position?: number;
  updatedById?: string | null;
  /** Default: now. The conversion keeps the row's own (fix round 1 of phase 9, I3). */
  updatedAt?: Date;
};

/**
 * Update one block. The page lock is taken first, then the patch is merged with
 * the stored row and the whole row is built again, so `content`, `props`, `type`, `direction` and `plainText`
 * always agree. A patch that touches none of type/content/props/direction
 * (a move) does not rebuild.
 *
 * Default policy: `reject` when the patch brings content or a type, `keep`
 * otherwise (the stored content is not the caller's to answer for).
 */
export async function updateBlockRaw(
  tx: Prisma.TransactionClient,
  blockId: string,
  patch: RawBlockPatch,
  opts: RawWriteOptions & {
    /**
     * Read the direction from new content when the patch sends content and no
     * direction (what `updateBlock` always did). Default false: the stored
     * direction stands, also for new content (what a batch update always did).
     */
    detectDirection?: boolean;
    /**
     * Fill the derived column (`plainText`) from the stored row and write it,
     * leaving the stored `type`, `content`, `props` and `direction` exactly as
     * they are (the conversion of a row that is already canonical, T051). The
     * patch may then carry only `parentBlockId`, `position` and `updatedById`.
     */
    derivedOnly?: boolean;
    /** The merged row built before the transaction (see `PrebuiltPatchRow`). */
    prebuilt?: PrebuiltPatchRow;
  } = {},
): Promise<PageBlockDTO> {
  if (
    opts.derivedOnly === true &&
    (patch.type !== undefined || patch.content !== undefined || patch.props !== undefined || patch.direction !== undefined)
  ) {
    throw new Error("updateBlockRaw: derivedOnly keeps the stored content; the patch may not change it");
  }
  // `pageId` never changes, so it is safe to read before the lock.
  const { pageId } = await tx.pageBlock.findUniqueOrThrow({ where: { id: blockId }, select: { pageId: true } });

  // Take the page row lock BEFORE reading the row we merge into: a concurrent
  // writer of this page has committed (and its change is visible to the read
  // below) or has not started. Reading first would let this write put back a
  // stale copy of a column the other writer changed. A caller that passes
  // `bump: false` has bumped this page earlier in the same transaction and so
  // already holds the lock. A rejected block still rolls the bump back with the
  // transaction.
  if (opts.bump !== false) await bumpContentVersion(tx, pageId);

  if (opts.derivedOnly === true) {
    const stored = await tx.pageBlock.findUniqueOrThrow({ where: { id: blockId } });
    const derived = toBlockRow(
      { id: stored.id, type: stored.type, content: stored.content, props: stored.props, direction: stored.direction },
      { onUnrecognised: "keep" },
    );
    const updated = await tx.pageBlock.update({
      where: { id: blockId },
      data: {
        plainText: derived.plainText,
        ...(patch.parentBlockId !== undefined && { parentBlockId: patch.parentBlockId }),
        ...(patch.position !== undefined && { position: patch.position }),
        ...(patch.updatedById !== undefined && { updatedById: patch.updatedById }),
        ...(patch.updatedAt !== undefined && { updatedAt: patch.updatedAt }),
      },
    });
    return blockToDTO(updated);
  }

  const rebuilds =
    patch.type !== undefined || patch.content !== undefined || patch.props !== undefined || patch.direction !== undefined;
  let row: ReturnType<typeof toBlockRow> | null = null;
  if (rebuilds) {
    const stored = await tx.pageBlock.findUniqueOrThrow({ where: { id: blockId } });
    await saveLegacyPreImages(tx, [stored]);
    row = opts.prebuilt && sameStoredRow(stored, opts.prebuilt.basis) ? opts.prebuilt.row : mergedRow(stored, patch, opts);
  }

  const updated = await tx.pageBlock.update({
    where: { id: blockId },
    data: {
      ...(row && {
        type: row.type,
        content: row.content,
        props: row.props,
        direction: row.direction,
        plainText: row.plainText,
      }),
      ...(patch.parentBlockId !== undefined && { parentBlockId: patch.parentBlockId }),
      ...(patch.position !== undefined && { position: patch.position }),
      ...(patch.updatedById !== undefined && { updatedById: patch.updatedById }),
      ...(patch.updatedAt !== undefined && { updatedAt: patch.updatedAt }),
    },
  });
  return blockToDTO(updated);
}

/**
 * The row of a patch merged into a stored row, as `updateBlockRaw` writes it: type, content and props replaced when
 * given; the direction given, else read from new content (`detectDirection`; content without text keeps the stored
 * one), else kept. Default policy: `reject` when the patch brings content or a type, `keep` otherwise.
 */
function mergedRow(
  stored: PageBlock,
  patch: Pick<RawBlockPatch, "type" | "content" | "props" | "direction">,
  opts: { detectDirection?: boolean; onUnrecognised?: UnrecognisedPolicy },
): BlockRowData {
  const detect = opts.detectDirection === true && patch.direction === undefined && Boolean(patch.content);
  const row = toBlockRow(
    {
      id: stored.id,
      type: patch.type ?? stored.type,
      content: patch.content !== undefined ? patch.content : stored.content,
      props: patch.props !== undefined ? patch.props : stored.props,
      direction: detect ? undefined : (patch.direction ?? stored.direction),
    },
    {
      onUnrecognised: opts.onUnrecognised ?? (patch.content !== undefined || patch.type !== undefined ? "reject" : "keep"),
      // Content the caller sent is input; the stored content a patch keeps is read as stored.
      source: patch.content !== undefined ? "input" : "stored",
    },
  );
  // Content with no letters or text at all leaves the stored direction alone.
  return detect && row.plainText === "" ? { ...row, direction: stored.direction } : row;
}

/** Whether `row` (read under the page lock) is still the row a prebuilt patch row was merged into. */
function sameStoredRow(row: PageBlock, basis: PageBlock): boolean {
  return (
    row.id === basis.id &&
    row.type === basis.type &&
    row.direction === basis.direction &&
    deepEqual(row.content, basis.content) &&
    deepEqual(row.props, basis.props)
  );
}

/** Delete one block (its children go with it by cascade). One version bump. */
export async function deleteBlockRaw(
  tx: Prisma.TransactionClient,
  blockId: string,
  opts: { bump?: boolean } = {},
): Promise<void> {
  const block = await tx.pageBlock.findUniqueOrThrow({ where: { id: blockId }, select: { pageId: true } });
  if (opts.bump !== false) await bumpContentVersion(tx, block.pageId);
  await tx.pageBlock.delete({ where: { id: blockId } });
}

// ─── The live document (spec 079, T014) ─────────────────────
//
// Every caller-facing writer below goes through `routeBlockWrite`
// (live/server-ops.ts): through this process's live document of the page when
// there is one (the plan, run inside the document's critical section), else
// the direct write to rows (the `direct` function, under the page lock). The
// caller's content is checked before either: a block that cannot be held is
// refused before anything touches the live document. No writer stores a
// `parentBlockId` other than null (R-B10): a parent given by a caller is still
// checked to be a block of the page and is then not stored.

type OrderRow = { id: string; position: number; createdAt: Date };

/** `BLOCK_LOAD_ORDER` for rows already in memory: `position`, then `createdAt`, then `id`. */
function loadOrder(a: OrderRow, b: OrderRow): number {
  if (a.position !== b.position) return a.position - b.position;
  const at = a.createdAt.getTime();
  const bt = b.createdAt.getTime();
  if (at !== bt) return at - bt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Every row of a page in the load order (inside a transaction: after the page lock). */
async function rowsInOrder(db: PrismaClient | Prisma.TransactionClient, pageId: string): Promise<OrderRow[]> {
  return db.pageBlock.findMany({ where: { pageId }, select: { id: true, position: true, createdAt: true }, orderBy: BLOCK_LOAD_ORDER });
}

/** The last row (load order) whose position is at most `position`: a block given that position goes right after it. */
function rowBefore(rows: OrderRow[], position: number, exclude?: string): string | null {
  let anchor: string | null = null;
  for (const row of rows) {
    if (row.id === exclude) continue;
    if (row.position <= position) anchor = row.id;
  }
  return anchor;
}

/**
 * `count` positions right after `anchorId` (load order), in order: one apart
 * when there is room before the next row (or no next row), else spread evenly
 * up to it. When the next row shares the anchor's position there is nothing in
 * between: the page's rows are first renumbered 0..n-1 in load order (what a
 * projection stores; ids unchanged). Null when the page has no such row.
 * Inside the write's transaction, after the page lock.
 */
async function positionsAfter(tx: Prisma.TransactionClient, rows: OrderRow[], anchorId: string, count: number): Promise<number[] | null> {
  const at = rows.findIndex((row) => row.id === anchorId);
  if (at < 0) return null;
  let anchor = rows[at]!.position;
  let next = rows[at + 1]?.position;
  if (next !== undefined && next <= anchor) {
    for (const [index, row] of rows.entries()) {
      if (row.position !== index) await tx.pageBlock.update({ where: { id: row.id }, data: { position: index } });
    }
    anchor = at;
    next = at + 1;
  }
  const step = next === undefined || next - anchor >= count + 1 ? 1 : (next - anchor) / (count + 1);
  return Array.from({ length: count }, (_, i) => anchor + step * (i + 1));
}

function lastPosition(rows: OrderRow[]): number {
  return rows.length > 0 ? Math.max(...rows.map((row) => row.position)) : 0;
}

/** The top-level block ids of the document; an empty page (one placeholder without an id) has none. */
function documentIds(ydoc: Y.Doc): string[] {
  return topLevelBlockIds(ydoc).filter((id): id is string => id !== null);
}

/**
 * Indexes given to `applyServerOp` count every top-level node, also one an
 * editor added without an id yet (the next pass gives it one): never the list
 * of ids alone (fix round 1, m3).
 */

/** The index at the end of the document. */
function documentEnd(ydoc: Y.Doc): number {
  return topLevelBlockIds(ydoc).length;
}

/**
 * Index right after `anchor` (null: the start; an anchor the document no
 * longer has: the end). With `moving`, among the nodes other than that block:
 * the `toIndex` of a move, the position afterwards.
 */
function indexAfter(ydoc: Y.Doc, anchor: string | null, moving?: string): number {
  if (anchor === null) return 0;
  if (moving === undefined) {
    const at = findTopLevelIndex(ydoc, anchor);
    return at < 0 ? documentEnd(ydoc) : at + 1;
  }
  const nodes = topLevelBlockIds(ydoc);
  const from = findTopLevelIndex(ydoc, moving);
  const others = from < 0 ? nodes : nodes.filter((_, i) => i !== from);
  const at = others.indexOf(anchor);
  return at < 0 ? others.length : at + 1;
}

function asDirection(direction: string): CanonicalBlock["direction"] {
  return direction === "ltr" || direction === "rtl" ? direction : "auto";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A caller's block, read once (T076 C1): its row, and the block of the live
 * document it is. Throws `BlockContentError` when the row builder refuses it
 * (`reject`); `block` is null when it is kept as stored (`keep`) but the
 * document cannot hold it.
 */
function documentBlockOf(
  id: string,
  input: { type: string; content?: unknown; props?: unknown; direction?: string },
  policy: UnrecognisedPolicy,
): { row: BlockRowData; block: CanonicalBlock | null } {
  const { row, unrecognised } = buildBlockRow(input, { onUnrecognised: policy });
  if (unrecognised || row.type === "") return { row, block: null };
  return {
    row,
    block: { id, type: row.type, content: row.content, props: isRecord(row.props) ? row.props : {}, direction: asDirection(row.direction) },
  };
}

/** The block at a top-level index of the document, or null when it is carried opaque (its row is the server's copy). */
function documentBlockAt(ydoc: Y.Doc, index: number): CanonicalBlock | null {
  const node = yDocToDoc(ydoc).content[index];
  if (!node) return null;
  if (node.type === "island" && node.attrs?.["blockType"] === OPAQUE_BLOCK_TYPE) return null;
  try {
    return nodeToBlock(node);
  } catch {
    return null;
  }
}

type BlockPatch = { type?: string; content?: unknown; props?: Record<string, unknown>; direction?: string };

function patchRebuilds(patch: BlockPatch): boolean {
  return patch.type !== undefined || patch.content !== undefined || patch.props !== undefined || patch.direction !== undefined;
}

/**
 * A patch merged into a block as `updateBlockRaw` merges it into a row: type,
 * content and props replaced when given; the direction given, else read from new
 * content (`detectDirection`; content without text keeps the old one), else kept.
 */
function mergedDocumentBlock(current: CanonicalBlock, patch: BlockPatch, detectDirection: boolean): CanonicalBlock {
  const detect = detectDirection && patch.direction === undefined && Boolean(patch.content);
  const merged = documentBlockOf(
    current.id,
    {
      type: patch.type ?? current.type,
      content: patch.content !== undefined ? patch.content : current.content,
      props: patch.props !== undefined ? patch.props : current.props,
      direction: detect ? undefined : (patch.direction ?? current.direction),
    },
    patch.content !== undefined || patch.type !== undefined ? "reject" : "keep",
  );
  if (merged.block === null) throw new BlockContentError(patch.type ?? current.type);
  if (detect && merged.row.plainText === "") return { ...merged.block, direction: current.direction };
  return merged.block;
}

function sameBlock(a: CanonicalBlock, b: CanonicalBlock): boolean {
  return a.type === b.type && a.direction === b.direction && deepEqual(a.content, b.content) && deepEqual(a.props, b.props);
}

/** What a plan answers when it refuses: the service's own error, or "carried opaque" (the write then runs beside the document). */
type PlanRefusal = { error: string; message: string } | { opaque: true };

const BLOCK_NOT_FOUND = { error: "NOT_FOUND", message: "Block not found" } as const;

/** A plan step that replaces (and moves) one block in the document copy. */
function planUpdate(
  ydoc: Y.Doc,
  apply: (op: ServerOp) => ServerOpResult,
  blockId: string,
  patch: BlockPatch,
  moveAfter: string | null | undefined,
  detectDirection: boolean,
  keepRichContent = false,
): PlanRefusal | null {
  const index = findTopLevelIndex(ydoc, blockId);
  if (index < 0) return BLOCK_NOT_FOUND;
  if (patchRebuilds(patch)) {
    const current = documentBlockAt(ydoc, index);
    if (current === null) return { opaque: true };
    if (keepRichContent && losesRichContent(current, patch)) {
      return { error: "VALIDATION_ERROR", message: new RichContentError(blockId).message };
    }
    let merged: CanonicalBlock;
    try {
      merged = mergedDocumentBlock(current, patch, detectDirection);
    } catch (error) {
      if (error instanceof BlockContentError) return { error: error.code, message: error.message };
      throw error;
    }
    if (!sameBlock(current, merged) && !apply({ op: "replace", blockId, block: merged }).ok) return BLOCK_NOT_FOUND;
  }
  if (moveAfter !== undefined) {
    if (!apply({ op: "move", blockId, toIndex: indexAfter(ydoc, moveAfter, blockId) }).ok) return BLOCK_NOT_FOUND;
  }
  return null;
}

/** Indexes of one longest strictly increasing subsequence of `values`. */
function longestIncreasing(values: number[]): Set<number> {
  const tails: number[] = [];
  const previous: number[] = new Array<number>(values.length).fill(-1);
  for (let i = 0; i < values.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]!]! < values[i]!) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) previous[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let i = tails.length > 0 ? tails[tails.length - 1]! : -1; i >= 0; i = previous[i]!) keep.add(i);
  return keep;
}

/**
 * Moves blocks of the document copy so its top level reads `target` (ids the
 * document does not have are skipped), moving as few blocks as it can: the
 * blocks that are already in target order stay, and only the others are moved
 * (each gets its own `move`, so a notice names a block that really moved).
 * `moved`, when given, names the blocks to move; the others are already in
 * order (a move or swap by index).
 */
function planOrder(ydoc: Y.Doc, apply: (op: ServerOp) => ServerOpResult, target: string[], moved?: Set<string>): boolean {
  const current = documentIds(ydoc);
  const present = new Set(current);
  const order = target.filter((id) => present.has(id));
  for (const id of current) if (!order.includes(id)) order.push(id);
  const rank = new Map(order.map((id, i) => [id, i]));
  let stay: Set<string>;
  if (moved) {
    stay = new Set(current.filter((id) => !moved.has(id)));
  } else {
    const keep = longestIncreasing(current.map((id) => rank.get(id)!));
    stay = new Set(current.filter((_, i) => keep.has(i)));
  }
  // Each block to move goes right after its predecessor in the target, in target order; the first one goes
  // before the first block with an id (a node without one stays where it is). Indexes count every node.
  for (const [i, id] of order.entries()) {
    if (stay.has(id)) continue;
    const from = findTopLevelIndex(ydoc, id);
    let toIndex: number;
    if (i === 0) {
      const others = topLevelBlockIds(ydoc).filter((_, k) => k !== from);
      const first = others.findIndex((other) => other !== null);
      toIndex = first < 0 ? 0 : first;
    } else {
      toIndex = indexAfter(ydoc, order[i - 1]!, id);
    }
    if (from === toIndex) continue;
    if (!apply({ op: "move", blockId: id, toIndex }).ok) return false;
  }
  return true;
}

function snapshotPage(prisma: PrismaClient, pageId: string, authorId: string | null): void {
  fireAndForget(recordSnapshot(prisma, { entityType: "PAGE", entityId: pageId, source: "USER", authorId }), "page-block:snapshot");
}

async function rowDTO(prisma: PrismaClient, blockId: string): Promise<PageBlockDTO | null> {
  const row = await prisma.pageBlock.findUnique({ where: { id: blockId } });
  return row ? blockToDTO(row) : null;
}

async function pageRowsDTO(prisma: PrismaClient, pageId: string): Promise<PageBlockDTO[]> {
  const blocks = await prisma.pageBlock.findMany({ where: { pageId }, orderBy: BLOCK_LOAD_ORDER });
  return blocks.map(blockToDTO);
}

/** The anchor rows a write addressed by position needs on the live path; not read when the live layer is off. */
async function orderForLive(prisma: PrismaClient, pageId: string): Promise<OrderRow[]> {
  return currentLiveDeps() ? rowsInOrder(prisma, pageId) : [];
}

function refusalResult(refusal: PlanRefusal): ServiceError {
  return "opaque" in refusal ? { error: "INTERNAL", message: "block carried opaque" } : refusal;
}

// ─── Insert ─────────────────────────────────────────────────

/**
 * A block made by a caller (as against a copy): an absent or "auto" direction is
 * read from the text, an explicit ltr/rtl is kept. This is what insert and batch
 * insert did before `toBlockRow` stored an explicit "auto" as given.
 */
function insertDirection(direction: string | undefined): string | undefined {
  return direction === "auto" ? undefined : direction;
}

export async function insertBlock(
  prisma: PrismaClient,
  input: {
    pageId: string;
    type: string;
    content?: unknown;
    props?: Record<string, unknown>;
    /** Checked to be a block of the page; not stored (R-B10). */
    parentBlockId?: string | null;
    position?: number;
    /**
     * Right after this block of the page (resolved under the page lock, or in
     * the live document); a block the page does not have means the end.
     * `position` is then not used.
     */
    afterBlockId?: string;
    direction?: string;
    createdById: string;
    /** Default `reject`; `keep` for a copy of a row that already exists. */
    onUnrecognised?: UnrecognisedPolicy;
    /** A copy of a row that already exists: its direction is stored as given, also "auto". */
    keepDirection?: boolean;
    /** The new block's id, made by the caller (a board that names its block before the block exists). */
    id?: string;
  },
): Promise<ServiceResult<PageBlockDTO>> {
  const page = await prisma.page.findFirst({ where: { id: input.pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  if (!(await parentBlockIsOnPage(prisma, input.pageId, [input.parentBlockId]))) {
    return { error: "NOT_FOUND", message: "Block not found" };
  }
  const closed = await blockTargetRefusal(prisma, input.pageId, input.createdById, [input]);
  if (closed) return closed;

  const direction = input.keepDirection ? input.direction : insertDirection(input.direction);
  const source = { type: input.type, content: input.content, props: input.props, direction };
  const id = input.id ?? newServerBlockId();
  // Read once, before anything else (T076 C1): the live document takes the block, a direct write the row.
  let built: { row: BlockRowData; block: CanonicalBlock | null };
  try {
    built = documentBlockOf(id, source, input.onUnrecognised ?? "reject");
  } catch (error) {
    return contentErrorResult(error);
  }
  const documentBlock = built.block;

  const order = input.afterBlockId === undefined && input.position !== undefined ? await orderForLive(prisma, input.pageId) : [];
  const anchor = input.afterBlockId !== undefined ? input.afterBlockId : input.position !== undefined ? rowBefore(order, input.position) : undefined;

  const direct = async (): Promise<PageBlockDTO> =>
    prisma.$transaction(async (tx) => {
      // The page lock first, then the position: two appends cannot both read the same last block.
      await bumpContentVersion(tx, input.pageId);
      let position = input.position;
      if (input.afterBlockId !== undefined || position === undefined) {
        const rows = await rowsInOrder(tx, input.pageId);
        position = (input.afterBlockId !== undefined ? (await positionsAfter(tx, rows, input.afterBlockId, 1))?.[0] : undefined) ?? lastPosition(rows) + 1;
      }
      const [created] = await createBlocksRaw(
        tx,
        input.pageId,
        [{ ...source, id, parentBlockId: null, position, row: built.row }],
        input.createdById,
        { onUnrecognised: input.onUnrecognised, bump: false },
      );
      return created!;
    });

  // Content the document cannot hold goes in as an opaque node, its row written with the document held.
  const plan: LivePlanner<PlanRefusal | null> | OpaqueRowsWrite =
    documentBlock === null
      ? {
          opaqueRows: [id],
          insert: {
            blockId: id,
            direction: direction ?? "auto",
            index: (ydoc) => (anchor === undefined ? documentEnd(ydoc) : indexAfter(ydoc, anchor)),
          },
        }
      : ({ ydoc, apply }) => {
          const index = anchor === undefined ? documentEnd(ydoc) : indexAfter(ydoc, anchor);
          const result = apply({ op: "insert", index, block: documentBlock });
          return result.ok ? { commit: true, value: null } : { commit: false, value: { error: "VALIDATION_ERROR", message: `Block cannot be inserted: ${result.reason}` } };
        };

  let routed;
  try {
    routed = await routeBlockWrite(input.pageId, input.createdById, plan, direct);
  } catch (error) {
    return contentErrorResult(error);
  }
  if (routed.via === "direct") {
    snapshotPage(prisma, input.pageId, input.createdById);
    return { data: routed.value };
  }
  if (routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  const row = await rowDTO(prisma, id);
  return row ? { data: row } : BLOCK_NOT_FOUND;
}

class AnchorMissingError extends Error {}

/**
 * Several blocks on one page as one write: a block that cannot be held writes
 * none of them and the answer names its index in `blocks`. Directly: one
 * transaction, the page lock first and the positions (last block, anchor block)
 * read under it. Live: one unit in the document.
 */
export async function insertBlocks(
  prisma: PrismaClient,
  input: {
    pageId: string;
    blocks: Array<{ type: string; content?: unknown; props?: Record<string, unknown> }>;
    /** Checked to be a block of the page; not stored (R-B10). */
    parentBlockId?: string | null;
    /** Position of the first block (the next ones follow by 1). Default: append after the page's last block. */
    startPosition?: number;
    /** Insert after this block of the page (`startPosition` is then not used). */
    afterBlockId?: string;
    createdById: string;
  },
): Promise<ServiceResult<PageBlockDTO[]>> {
  const page = await prisma.page.findFirst({ where: { id: input.pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  if (!(await parentBlockIsOnPage(prisma, input.pageId, [input.parentBlockId]))) {
    return { error: "NOT_FOUND", message: "Block not found" };
  }
  const closed = await blockTargetRefusal(prisma, input.pageId, input.createdById, input.blocks);
  if (closed) return closed;

  const ids = input.blocks.map(() => newServerBlockId());
  // Each block read once, before anything else, on one budget of filler cells (T076 C1).
  let built: Array<{ row: BlockRowData; block: CanonicalBlock }>;
  try {
    built = oneFillerBudget(() =>
      input.blocks.map((b, i) => {
        try {
          const one = documentBlockOf(ids[i]!, { type: b.type, content: b.content, props: b.props, direction: insertDirection(undefined) }, "reject");
          if (one.block === null) throw new BlockContentError(b.type);
          return { row: one.row, block: one.block };
        } catch (error) {
          if (error instanceof BlockContentError) throw error.atIndex(i);
          throw error;
        }
      }),
    );
  } catch (error) {
    return contentErrorResult(error);
  }
  const documentBlocks = built.map((b) => b.block);

  const order = input.afterBlockId === undefined && input.startPosition !== undefined ? await orderForLive(prisma, input.pageId) : [];
  const startAnchor = input.startPosition !== undefined ? rowBefore(order, input.startPosition) : undefined;

  const direct = (): Promise<PageBlockDTO[]> =>
    prisma.$transaction(async (tx) => {
      // The page lock first; every position below is read under it.
      await bumpContentVersion(tx, input.pageId);
      let start = input.startPosition ?? 0;
      let positions: number[] | null = null;
      if (input.afterBlockId !== undefined) {
        positions = await positionsAfter(tx, await rowsInOrder(tx, input.pageId), input.afterBlockId, input.blocks.length);
        if (!positions) throw new AnchorMissingError();
      } else if (input.startPosition === undefined) {
        start = lastPosition(await rowsInOrder(tx, input.pageId)) + 1;
      }
      return createBlocksRaw(
        tx,
        input.pageId,
        input.blocks.map((b, i) => ({
          type: b.type,
          content: b.content,
          props: b.props,
          parentBlockId: null,
          position: positions ? positions[i]! : start + i,
          direction: insertDirection(undefined),
          row: built[i]!.row,
        })),
        input.createdById,
        { indexErrors: true, bump: false },
      );
    });

  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) => {
    let index: number;
    if (input.afterBlockId !== undefined) {
      const at = findTopLevelIndex(ydoc, input.afterBlockId);
      if (at < 0) return { commit: false, value: { error: "NOT_FOUND", message: "afterBlockId block not found" } };
      index = at + 1;
    } else if (startAnchor !== undefined) {
      index = indexAfter(ydoc, startAnchor);
    } else {
      index = documentEnd(ydoc);
    }
    for (const [i, block] of documentBlocks.entries()) {
      const result = apply({ op: "insert", index: index + i, block });
      if (!result.ok) return { commit: false, value: { error: "VALIDATION_ERROR", message: `Block cannot be inserted: ${result.reason}` } };
    }
    return { commit: true, value: null };
  };

  let routed;
  try {
    routed = await routeBlockWrite(input.pageId, input.createdById, plan, direct);
  } catch (error) {
    if (error instanceof AnchorMissingError) return { error: "NOT_FOUND", message: "afterBlockId block not found" };
    return contentErrorResult(error);
  }
  if (routed.via === "direct") {
    if (routed.value.length > 0) snapshotPage(prisma, input.pageId, input.createdById);
    return { data: routed.value };
  }
  if (routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  const rows = await prisma.pageBlock.findMany({ where: { id: { in: ids } } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return { data: ids.flatMap((id) => (byId.has(id) ? [blockToDTO(byId.get(id)!)] : [])) };
}

/**
 * The first block of `blocks` that cannot be held, as the answer a write of
 * them would give; `null` when all can. For a caller that has something to
 * create before the blocks (a page) and wants nothing created when one is
 * rejected.
 */
export function firstRejectedBlock(
  blocks: Array<{ type: string; content?: unknown; props?: Record<string, unknown> }>,
): { error: "INVALID_BLOCK_CONTENT"; message: string } | null {
  return oneFillerBudget(() => {
    for (const [index, b] of blocks.entries()) {
      try {
        toBlockRow(b);
      } catch (error) {
        if (error instanceof BlockContentError) return { error: error.code, message: error.atIndex(index).message };
        throw error;
      }
    }
    return null;
  });
}

// ─── Update ─────────────────────────────────────────────────

/**
 * Refuses, before anything is written, content the merged row could not hold, and returns the row so the write
 * uses it instead of building it again in its transaction (T076 C1). Nothing to check when the patch brings no
 * content and no type (the stored content is not the caller's to answer for).
 */
function checkMergedRow(stored: PageBlock, patch: BlockPatch, detectDirection: boolean): PrebuiltPatchRow | undefined {
  if (patch.content === undefined && patch.type === undefined) return undefined;
  return { row: mergedRow(stored, patch, { detectDirection, onUnrecognised: "reject" }), basis: stored };
}

/** The row of a block the live document carries opaque, written with the document held (C2). */
function opaqueRowUpdate(
  prisma: PrismaClient,
  pageId: string,
  blockId: string,
  contentPatch: BlockPatch,
  updatedById: string,
  keepRich: boolean,
  prebuilt?: PrebuiltPatchRow,
): Promise<PageBlockDTO> {
  return prisma.$transaction(async (tx) => {
    await bumpContentVersion(tx, pageId);
    const current = await tx.pageBlock.findUnique({ where: { id: blockId } });
    if (keepRich && current && losesRichContent(current, contentPatch)) throw new RichContentError(blockId);
    return updateBlockRaw(tx, blockId, { ...contentPatch, updatedById }, { bump: false, detectDirection: true, prebuilt });
  });
}

export async function updateBlock(
  prisma: PrismaClient,
  blockId: string,
  patch: {
    content?: unknown;
    props?: Record<string, unknown>;
    direction?: string;
    type?: string;
    /** Checked to be a block of the page; only `null` is stored (R-B10). */
    parentBlockId?: string | null;
    position?: number;
    updatedById: string;
    /** Refuse text-form content over a block that cannot be one text (the assistant tools; T018). */
    keepRichContent?: boolean;
  },
): Promise<ServiceResult<PageBlockDTO>> {
  const block = await prisma.pageBlock.findUnique({ where: { id: blockId } });
  if (!block) return { error: "NOT_FOUND", message: "Block not found" };

  // A new parentBlockId must name a block of the block's OWN page (R5).
  if (!(await parentBlockIsOnPage(prisma, block.pageId, [patch.parentBlockId]))) {
    return { error: "NOT_FOUND", message: "Block not found" };
  }
  const closed = await blockTargetRefusal(prisma, block.pageId, patch.updatedById, [patch]);
  if (closed) return closed;
  const contentPatch: BlockPatch = { type: patch.type, content: patch.content, props: patch.props, direction: patch.direction };
  let prebuilt: PrebuiltPatchRow | undefined;
  try {
    prebuilt = checkMergedRow(block, contentPatch, true);
  } catch (error) {
    return contentErrorResult(error);
  }

  const order = patch.position !== undefined ? await orderForLive(prisma, block.pageId) : [];
  const moveAfter = patch.position !== undefined ? rowBefore(order, patch.position, blockId) : undefined;

  const keepRich = patch.keepRichContent === true;
  const direct = (): Promise<PageBlockDTO> =>
    prisma.$transaction(async (tx) => {
      if (keepRich) {
        // The page lock first; the block is read under it.
        await bumpContentVersion(tx, block.pageId);
        const current = await tx.pageBlock.findUnique({ where: { id: blockId } });
        if (current && losesRichContent(current, contentPatch)) throw new RichContentError(blockId);
      }
      return updateBlockRaw(tx, blockId, {
        ...contentPatch,
        ...(patch.parentBlockId === null && { parentBlockId: null }),
        position: patch.position,
        updatedById: patch.updatedById,
      }, { detectDirection: true, prebuilt, ...(keepRich && { bump: false }) });
    });
  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) => {
    const refusal = planUpdate(ydoc, apply, blockId, contentPatch, moveAfter, true, keepRich);
    return refusal ? { commit: false, value: refusal } : { commit: true, value: null };
  };

  let routed;
  try {
    routed = await routeBlockWrite(block.pageId, patch.updatedById, plan, direct);
    // A block the document carries opaque: a move is made in the document, the row is written with it held.
    if (routed.via === "live" && routed.result.status === "refused" && routed.result.value && "opaque" in routed.result.value) {
      if (moveAfter !== undefined) {
        const moved = await routeBlockWrite<PlanRefusal | null, PageBlockDTO>(block.pageId, patch.updatedById, ({ ydoc, apply }) => {
          const refusal = planUpdate(ydoc, apply, blockId, {}, moveAfter, true);
          return refusal ? { commit: false, value: refusal } : { commit: true, value: null };
        }, direct);
        if (moved.via === "direct" || moved.result.status === "refused") {
          routed = moved;
        } else {
          routed = await routeBlockWrite<PlanRefusal | null, PageBlockDTO>(block.pageId, patch.updatedById, { opaqueRows: [blockId] }, () =>
            opaqueRowUpdate(prisma, block.pageId, blockId, contentPatch, patch.updatedById, keepRich, prebuilt),
          );
        }
      } else {
        routed = await routeBlockWrite<PlanRefusal | null, PageBlockDTO>(block.pageId, patch.updatedById, { opaqueRows: [blockId] }, () =>
          opaqueRowUpdate(prisma, block.pageId, blockId, contentPatch, patch.updatedById, keepRich, prebuilt),
        );
      }
    }
  } catch (error) {
    return contentErrorResult(error);
  }
  if (routed.via === "direct") {
    snapshotPage(prisma, block.pageId, patch.updatedById);
    return { data: routed.value };
  }
  if (routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  const row = await rowDTO(prisma, blockId);
  return row ? { data: row } : BLOCK_NOT_FOUND;
}

// ─── Delete ─────────────────────────────────────────────────

/**
 * Copies a block of a page right after it. On a page open here the live
 * document is projected first, so the copy is of what people see, not of an
 * older stored row (fix round 1, m6). A row the package does not recognise is
 * copied as it is.
 */
export async function cloneBlock(
  prisma: PrismaClient,
  pageId: string,
  blockId: string,
  createdById: string,
): Promise<ServiceResult<PageBlockDTO>> {
  const deps = currentLiveDeps();
  const live = deps ? await liveDocOf(deps, pageId) : undefined;
  if (deps && live) await projectNow(deps, live);
  const block = await prisma.pageBlock.findFirst({ where: { id: blockId, pageId } });
  if (!block) return { error: "NOT_FOUND", message: "Block not found" };
  return insertBlock(prisma, {
    pageId,
    type: block.type,
    content: block.content ?? {},
    props: (block.props ?? {}) as Record<string, unknown>,
    afterBlockId: block.id,
    direction: block.direction ?? "auto",
    keepDirection: true,
    createdById,
    onUnrecognised: "keep",
  });
}

export async function deleteBlock(
  prisma: PrismaClient,
  blockId: string,
  actorId: string | null = null,
): Promise<ServiceResult<{ deleted: true }>> {
  const block = await prisma.pageBlock.findUnique({ where: { id: blockId } });
  if (!block) return { error: "NOT_FOUND", message: "Block not found" };

  const direct = async (): Promise<void> => {
    // Cascade delete is handled by Prisma's onDelete: Cascade on childBlocks
    await prisma.$transaction((tx) => deleteBlockRaw(tx, blockId));
  };
  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) =>
    findTopLevelIndex(ydoc, blockId) < 0 || !apply({ op: "delete", blockId }).ok
      ? { commit: false, value: BLOCK_NOT_FOUND }
      : { commit: true, value: null };

  let routed;
  try {
    routed = await routeBlockWrite(block.pageId, actorId, plan, direct);
  } catch (error) {
    return contentErrorResult(error);
  }
  if (routed.via === "direct") {
    snapshotPage(prisma, block.pageId, actorId);
    return { data: { deleted: true } };
  }
  if (routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  return { data: { deleted: true } };
}

// ─── Reorder ────────────────────────────────────────────────

export async function reorderBlocks(
  prisma: PrismaClient,
  pageId: string,
  /** `parentBlockId` is checked to be a block of the page; only `null` is stored (R-B10). */
  moves: Array<{ id: string; parentBlockId?: string | null; position: number }>,
  actorId: string | null = null,
): Promise<ServiceResult<PageBlockDTO[]>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // Every moved id must be a block of THIS page (spec 078): an id from another
  // page or workspace would otherwise be reordered by id alone. Answered like
  // a missing block. Duplicate entries in the payload are tolerated.
  const moveIds = [...new Set(moves.map((move) => move.id))];
  if (moveIds.length > 0) {
    const owned = await prisma.pageBlock.count({ where: { id: { in: moveIds }, pageId } });
    if (owned !== moveIds.length) return { error: "NOT_FOUND", message: "Block not found" };
  }
  // Each move's new parent must also be a block of THIS page (R5).
  if (!(await parentBlockIsOnPage(prisma, pageId, moves.map((move) => move.parentBlockId)))) {
    return { error: "NOT_FOUND", message: "Block not found" };
  }

  const direct = async (): Promise<void> => {
    await prisma.$transaction(async (tx) => {
      if (moves.length > 0) await bumpContentVersion(tx, pageId);
      for (const move of moves) {
        await tx.pageBlock.update({
          where: { id: move.id },
          data: { position: move.position, ...(move.parentBlockId === null && { parentBlockId: null }) },
        });
      }
    });
  };

  // Live: the document's blocks sorted by their new positions; a block not moved keeps its row's position, and
  // a block the rows do not have yet stays right after the block before it.
  const order = await orderForLive(prisma, pageId);
  const rowPosition = new Map(order.map((row) => [row.id, row.position]));
  const target = new Map(moves.map((move) => [move.id, move.position]));
  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) => {
    const ids = documentIds(ydoc);
    let carried = Number.NEGATIVE_INFINITY;
    const keyed = ids.map((id, i) => {
      const key = target.get(id) ?? rowPosition.get(id) ?? carried;
      carried = key;
      return { id, key, i };
    });
    keyed.sort((a, b) => a.key - b.key || a.i - b.i);
    return planOrder(ydoc, apply, keyed.map((k) => k.id)) ? { commit: true, value: null } : { commit: false, value: BLOCK_NOT_FOUND };
  };

  let routed;
  try {
    routed = moves.length === 0 ? ({ via: "direct", value: undefined } as const) : await routeBlockWrite(pageId, actorId, plan, direct);
  } catch (error) {
    return contentErrorResult(error);
  }
  if (routed.via === "live" && routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  if (routed.via === "direct") snapshotPage(prisma, pageId, actorId);
  return { data: await pageRowsDTO(prisma, pageId) };
}

// ─── By index (assistant tools; R-D9, R-D22) ────────────────
//
// The index is a position among the page's blocks as people see them: the
// live document's top level when this process holds one, else every row of
// the page in the load order, read under the page lock. The target is resolved
// there, never from a read made before.
//
// A write the live document took and then lost (it was reset before the rows
// stored the operation, or the pass that stored it lost its confirmation) is
// made once more directly (`routeBlockWrite`). That fallback is tied to the
// block ids the live attempt resolved and never looks the position up again
// (T096): the rows may hold another writer's change, and the position may now
// name another block. A target that is gone counts as done for a delete and
// answers NOT_FOUND for the others; a move or swap whose result the rows
// already hold changes nothing. A write that never had a live attempt resolves
// the position in the rows, as before.

class IndexError extends Error {}

/** A block the live attempt resolved is no longer on the page (the fallback answers NOT_FOUND). */
class ResolvedBlockGone extends Error {}

/** The fallback finds the rows already as the write would leave them: its transaction is rolled back, nothing changes. */
class NothingToChange extends Error {}

function checkIndex(name: string, index: number, length: number, withRange = true): void {
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw new IndexError(withRange ? `${name} ${index} out of range (0-${length - 1})` : `${name} ${index} out of range`);
  }
}

function indexErrorResult(error: unknown): ServiceError {
  if (error instanceof IndexError) return { error: "VALIDATION_ERROR", message: error.message };
  if (error instanceof ResolvedBlockGone) return BLOCK_NOT_FOUND;
  return contentErrorResult(error);
}

/**
 * Runs a fallback's transaction; `false` when it threw `NothingToChange` (rolled
 * back: no row and no version changed), else `true`.
 */
async function changedUnlessHeld(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    if (error instanceof NothingToChange) return false;
    throw error;
  }
}

/**
 * A reorder by index: `resolve` turns the index arguments into the block ids
 * the write addresses (throws `IndexError`), `order` gives the page's order
 * once the write is made from the current order and those ids (null when a
 * block it needs is gone), `moved` names the blocks it moves.
 */
type IndexedReorder<R> = {
  resolve: (ids: string[]) => R;
  order: (ids: string[], resolved: R) => string[] | null;
  moved: (resolved: R) => string[];
};

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** The ids of the page in the order `reorder` turns them into, given the current order. */
async function routeIndexedReorder<R>(
  prisma: PrismaClient,
  pageId: string,
  actorId: string | null,
  reorder: IndexedReorder<R>,
): Promise<ServiceResult<PageBlockDTO[]>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  /** The block ids the live attempt resolved (the last run of the plan, the one applied); null: no live attempt. */
  let resolvedLive: { value: R } | null = null;

  const direct = (): Promise<boolean> =>
    changedUnlessHeld(() =>
      prisma.$transaction(async (tx) => {
        await bumpContentVersion(tx, pageId);
        const rows = await rowsInOrder(tx, pageId);
        const ids = rows.map((row) => row.id);
        let target: string[];
        if (resolvedLive === null) {
          target = reorder.order(ids, reorder.resolve(ids)) ?? ids;
        } else {
          const ordered = reorder.order(ids, resolvedLive.value);
          if (ordered === null) throw new ResolvedBlockGone();
          if (sameOrder(ordered, ids)) throw new NothingToChange();
          target = ordered;
        }
        for (const [position, id] of target.entries()) {
          const row = rows.find((r) => r.id === id)!;
          if (row.position !== position) await tx.pageBlock.update({ where: { id }, data: { position } });
        }
      }),
    );
  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) => {
    try {
      const ids = documentIds(ydoc);
      const resolved = reorder.resolve(ids);
      resolvedLive = { value: resolved };
      const target = reorder.order(ids, resolved);
      if (target === null) return { commit: false, value: BLOCK_NOT_FOUND };
      return planOrder(ydoc, apply, target, new Set(reorder.moved(resolved))) ? { commit: true, value: null } : { commit: false, value: BLOCK_NOT_FOUND };
    } catch (error) {
      if (error instanceof IndexError) return { commit: false, value: { error: "VALIDATION_ERROR", message: error.message } };
      throw error;
    }
  };

  let routed;
  try {
    routed = await routeBlockWrite(pageId, actorId, plan, direct);
  } catch (error) {
    return indexErrorResult(error);
  }
  if (routed.via === "live" && routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  if (routed.via === "direct" && routed.value) snapshotPage(prisma, pageId, actorId);
  return { data: await pageRowsDTO(prisma, pageId) };
}

/**
 * `move_block`: the block at `fromIndex` ends at `toIndex`. Answers every row of the page, as reorder does.
 * Resolved as the moved block and its new neighbour: the block it ends right after, or, when it ends first,
 * the block it ends right before.
 */
export function moveBlockAt(prisma: PrismaClient, pageId: string, fromIndex: number, toIndex: number, actorId: string | null): Promise<ServiceResult<PageBlockDTO[]>> {
  type Move = { target: string; after: string | null; before: string | null };
  return routeIndexedReorder<Move>(prisma, pageId, actorId, {
    resolve: (ids) => {
      checkIndex("fromIndex", fromIndex, ids.length);
      checkIndex("toIndex", toIndex, ids.length);
      const ordered = [...ids];
      const [target] = ordered.splice(fromIndex, 1);
      ordered.splice(toIndex, 0, target!);
      return { target: target!, after: toIndex > 0 ? ordered[toIndex - 1]! : null, before: toIndex > 0 ? null : (ordered[1] ?? null) };
    },
    order: (ids, { target, after, before }) => {
      if (!ids.includes(target)) return null;
      const others = ids.filter((id) => id !== target);
      if (after !== null) {
        const at = others.indexOf(after);
        if (at < 0) return null;
        others.splice(at + 1, 0, target);
      } else if (before !== null) {
        const at = others.indexOf(before);
        if (at < 0) return null;
        others.splice(at, 0, target);
      } else {
        return [...ids];
      }
      return others;
    },
    moved: ({ target }) => [target],
  });
}

/**
 * `swap_blocks`: the blocks at `indexA` and `indexB` change places. Resolved as the two blocks in their order
 * before the swap; the swap already holds when the later one comes first.
 */
export function swapBlocksAt(prisma: PrismaClient, pageId: string, indexA: number, indexB: number, actorId: string | null): Promise<ServiceResult<PageBlockDTO[]>> {
  type Swap = { first: string; second: string };
  return routeIndexedReorder<Swap>(prisma, pageId, actorId, {
    resolve: (ids) => {
      checkIndex("indexA", indexA, ids.length, false);
      checkIndex("indexB", indexB, ids.length, false);
      return { first: ids[Math.min(indexA, indexB)]!, second: ids[Math.max(indexA, indexB)]! };
    },
    order: (ids, { first, second }) => {
      const a = ids.indexOf(first);
      const b = ids.indexOf(second);
      if (a < 0 || b < 0) return null;
      const ordered = [...ids];
      if (a < b) [ordered[a], ordered[b]] = [second, first];
      return ordered;
    },
    moved: ({ first, second }) => [first, second],
  });
}

/** `delete_block_by_index`. */
export async function deleteBlockAt(prisma: PrismaClient, pageId: string, index: number, actorId: string | null): Promise<ServiceResult<{ deleted: true }>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };
  /** The block the live attempt resolved; null: no live attempt. */
  let resolvedLive: string | null = null;
  const direct = (): Promise<boolean> =>
    changedUnlessHeld(() =>
      prisma.$transaction(async (tx) => {
        await bumpContentVersion(tx, pageId);
        if (resolvedLive !== null) {
          // Gone already (deleted by the lost attempt's own commit, or by someone else): done, nothing more.
          if ((await tx.pageBlock.count({ where: { id: resolvedLive, pageId } })) === 0) throw new NothingToChange();
          await deleteBlockRaw(tx, resolvedLive, { bump: false });
          return;
        }
        const rows = await rowsInOrder(tx, pageId);
        checkIndex("index", index, rows.length);
        await deleteBlockRaw(tx, rows[index]!.id, { bump: false });
      }),
    );
  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) => {
    const ids = documentIds(ydoc);
    if (!Number.isInteger(index) || index < 0 || index >= ids.length) {
      return { commit: false, value: { error: "VALIDATION_ERROR", message: `index ${index} out of range (0-${ids.length - 1})` } };
    }
    resolvedLive = ids[index]!;
    return apply({ op: "delete", blockId: resolvedLive }).ok ? { commit: true, value: null } : { commit: false, value: BLOCK_NOT_FOUND };
  };
  let routed;
  try {
    routed = await routeBlockWrite(pageId, actorId, plan, direct);
  } catch (error) {
    return indexErrorResult(error);
  }
  if (routed.via === "live" && routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  if (routed.via === "direct" && routed.value) snapshotPage(prisma, pageId, actorId);
  return { data: { deleted: true } };
}

/** `update_block_by_index`. */
export async function updateBlockAt(
  prisma: PrismaClient,
  pageId: string,
  index: number,
  patch: { type?: string; content?: unknown; props?: Record<string, unknown>; updatedById: string; keepRichContent?: boolean },
): Promise<ServiceResult<PageBlockDTO>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };
  const closed = await blockTargetRefusal(prisma, pageId, patch.updatedById, [patch]);
  if (closed) return closed;
  const contentPatch: BlockPatch = { type: patch.type, content: patch.content, props: patch.props };
  let targetId: string | null = null;
  /** Whether `targetId` came from the live attempt (the fallback then never looks the index up again). */
  let resolvedLive = false;
  // The row is built here, before the transaction, from the block at the index as stored now (T076 C1); the write
  // uses it when that block is still the one at the index, unchanged, under the page lock. It is only a head start:
  // on a live page the stored rows can be behind what people see, so the block at the index may be another one.
  // When the patch does not fit the stored block, nothing is answered here: the live plan or the direct write,
  // which resolve the index for real, decide (T076 re-review R2).
  let prebuilt: PrebuiltPatchRow | undefined;
  try {
    const rows = await rowsInOrder(prisma, pageId);
    const at = Number.isInteger(index) && index >= 0 && index < rows.length ? rows[index] : undefined;
    const basis = at ? await prisma.pageBlock.findUnique({ where: { id: at.id } }) : null;
    if (basis) prebuilt = checkMergedRow(basis, contentPatch, true);
  } catch (error) {
    if (!(error instanceof BlockContentError)) throw error;
    prebuilt = undefined;
  }

  const direct = (): Promise<PageBlockDTO> =>
    prisma.$transaction(async (tx) => {
      await bumpContentVersion(tx, pageId);
      if (resolvedLive && targetId !== null) {
        if ((await tx.pageBlock.count({ where: { id: targetId, pageId } })) === 0) throw new ResolvedBlockGone();
      } else {
        const rows = await rowsInOrder(tx, pageId);
        checkIndex("index", index, rows.length);
        targetId = rows[index]!.id;
      }
      const id = targetId!;
      if (patch.keepRichContent) {
        const current = await tx.pageBlock.findUnique({ where: { id } });
        if (current && losesRichContent(current, contentPatch)) throw new RichContentError(id);
      }
      return updateBlockRaw(tx, id, { ...contentPatch, updatedById: patch.updatedById }, { bump: false, detectDirection: true, prebuilt });
    });
  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) => {
    const ids = documentIds(ydoc);
    if (!Number.isInteger(index) || index < 0 || index >= ids.length) {
      return { commit: false, value: { error: "VALIDATION_ERROR", message: `index ${index} out of range (0-${ids.length - 1})` } };
    }
    targetId = ids[index]!;
    resolvedLive = true;
    const refusal = planUpdate(ydoc, apply, targetId, contentPatch, undefined, true, patch.keepRichContent === true);
    return refusal ? { commit: false, value: refusal } : { commit: true, value: null };
  };

  let routed;
  try {
    routed = await routeBlockWrite(pageId, patch.updatedById, plan, direct);
    // The block at the index is carried opaque: its row is written with the document held.
    const opaqueId: string | null = targetId;
    if (opaqueId !== null && routed.via === "live" && routed.result.status === "refused" && routed.result.value && "opaque" in routed.result.value) {
      routed = await routeBlockWrite<PlanRefusal | null, PageBlockDTO>(pageId, patch.updatedById, { opaqueRows: [opaqueId] }, () =>
        opaqueRowUpdate(prisma, pageId, opaqueId, contentPatch, patch.updatedById, patch.keepRichContent === true),
      );
    }
  } catch (error) {
    return indexErrorResult(error);
  }
  if (routed.via === "direct") {
    snapshotPage(prisma, pageId, patch.updatedById);
    return { data: routed.value };
  }
  if (routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);
  const row = targetId === null ? null : await rowDTO(prisma, targetId);
  return row ? { data: row } : BLOCK_NOT_FOUND;
}

// ─── Batch Mutate ───────────────────────────────────────────

export async function batchMutate(
  prisma: PrismaClient,
  pageId: string,
  operations: BatchBlockOperation[],
  userId: string,
): Promise<ServiceResult<PageBlockDTO[]>> {
  const page = await prisma.page.findFirst({ where: { id: pageId, deletedAt: null } });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  // Update/delete targets must all be blocks of THIS page (spec 078, same rule
  // as reorderBlocks). Inserts carry no id and are out of scope here.
  const targetIds = operations
    .filter((op) => op.op !== "insert")
    .map((op) => op.blockId);
  const targets = targetIds.length > 0 ? await prisma.pageBlock.findMany({ where: { id: { in: targetIds }, pageId } }) : [];
  if (targets.length !== new Set(targetIds).size) return { error: "NOT_FOUND", message: "Block not found" };
  // Every parentBlockId carried by an insert/update operation must also be a
  // block of THIS page (R5); it is not stored (R-B10).
  const parentIds = operations.flatMap((op) =>
    op.op === "delete" ? [] : [op.data.parentBlockId],
  );
  if (!(await parentBlockIsOnPage(prisma, pageId, parentIds))) {
    return { error: "NOT_FOUND", message: "Block not found" };
  }
  const closed = await blockTargetRefusal(prisma, pageId, userId, operations.flatMap((op) => (op.op === "delete" ? [] : [op.data])));
  if (closed) return closed;

  // Every block the batch brings is checked before anything is written or touches the live document.
  // Each block read once (T076 C1): the live document takes the inserted blocks, a direct write the rows.
  const stored = new Map(targets.map((row) => [row.id, row]));
  const insertIds = new Map<number, string>();
  const inserts = new Map<number, { row: BlockRowData; block: CanonicalBlock | null }>();
  const updates = new Map<number, PrebuiltPatchRow>();
  try {
    for (const [i, op] of operations.entries()) {
      if (op.op === "insert") {
        const id = newServerBlockId();
        insertIds.set(i, id);
        inserts.set(
          i,
          documentBlockOf(id, { type: op.data.type, content: op.data.content, props: op.data.props, direction: insertDirection(op.data.direction) }, "reject"),
        );
      } else if (op.op === "update") {
        // A batch update keeps the stored direction for new content (what it always did).
        const prebuilt = checkMergedRow(stored.get(op.blockId)!, op.data, false);
        if (prebuilt) updates.set(i, prebuilt);
      }
    }
  } catch (error) {
    return contentErrorResult(error);
  }

  const direct = async (): Promise<void> => {
    await prisma.$transaction(async (tx) => {
      // One bump for the whole batch; the operations below do not bump again.
      if (operations.length > 0) await bumpContentVersion(tx, pageId);
      for (const [i, op] of operations.entries()) {
        switch (op.op) {
          case "insert": {
            let position = op.data.position;
            if (position === undefined) position = lastPosition(await rowsInOrder(tx, pageId)) + 1;
            await createBlocksRaw(
              tx,
              pageId,
              [
                {
                  type: op.data.type,
                  content: op.data.content,
                  props: op.data.props,
                  parentBlockId: null,
                  position,
                  direction: insertDirection(op.data.direction),
                  row: inserts.get(i)!.row,
                },
              ],
              userId,
              { bump: false },
            );
            break;
          }
          case "update": {
            await updateBlockRaw(
              tx,
              op.blockId,
              {
                content: op.data.content,
                props: op.data.props,
                direction: op.data.direction,
                type: op.data.type,
                ...(op.data.parentBlockId === null && { parentBlockId: null }),
                position: op.data.position,
                updatedById: userId,
              },
              { bump: false, prebuilt: updates.get(i) },
            );
            break;
          }
          case "delete": {
            await deleteBlockRaw(tx, op.blockId, { bump: false });
            break;
          }
        }
      }
    });
  };

  // Nothing to write: the rows as the page's live document has them.
  if (operations.length === 0) {
    const deps = currentLiveDeps();
    const live = deps ? await liveDocOf(deps, pageId) : undefined;
    if (deps && live) await projectNow(deps, live);
    return { data: await pageRowsDTO(prisma, pageId) };
  }

  const order = operations.some((op) => op.op !== "delete" && op.data.position !== undefined) ? await orderForLive(prisma, pageId) : [];
  // Updates of blocks the document carries opaque (as the last planning found them): their rows are written
  // after the plan, with the document held; a move of such a block is made in the document by the plan.
  let opaqueUpdates: Array<{ blockId: string; patch: BlockPatch; prebuilt?: PrebuiltPatchRow }> = [];
  const plan: LivePlanner<PlanRefusal | null> = ({ ydoc, apply }) => {
    opaqueUpdates = [];
    for (const [i, op] of operations.entries()) {
      let refusal: PlanRefusal | null = null;
      if (op.op === "insert") {
        const block = inserts.get(i)!.block;
        if (block === null) return { commit: false, value: { error: "INVALID_BLOCK_CONTENT", message: "Block cannot be inserted" } };
        const index = op.data.position === undefined ? documentEnd(ydoc) : indexAfter(ydoc, rowBefore(order, op.data.position));
        if (!apply({ op: "insert", index, block }).ok) refusal = BLOCK_NOT_FOUND;
      } else if (op.op === "update") {
        const moveAfter = op.data.position !== undefined ? rowBefore(order, op.data.position, op.blockId) : undefined;
        // A batch update keeps the stored direction for new content (what it always did).
        refusal = planUpdate(ydoc, apply, op.blockId, op.data, moveAfter, false);
        if (refusal && "opaque" in refusal) {
          const patch: BlockPatch = { type: op.data.type, content: op.data.content, props: op.data.props, direction: op.data.direction };
          opaqueUpdates.push({ blockId: op.blockId, patch, prebuilt: updates.get(i) });
          refusal = moveAfter === undefined ? null : planUpdate(ydoc, apply, op.blockId, {}, moveAfter, false);
        }
      } else if (findTopLevelIndex(ydoc, op.blockId) < 0 || !apply({ op: "delete", blockId: op.blockId }).ok) {
        refusal = BLOCK_NOT_FOUND;
      }
      if (refusal) return { commit: false, value: refusal };
    }
    return { commit: true, value: null };
  };

  let routed;
  try {
    routed = await routeBlockWrite<PlanRefusal | null, void>(pageId, userId, plan, direct);
    const opaque = opaqueUpdates;
    if (routed.via === "live" && routed.result.status === "applied" && opaque.length > 0) {
      await routeBlockWrite<PlanRefusal | null, void>(pageId, userId, { opaqueRows: opaque.map((u) => u.blockId) }, () =>
        prisma.$transaction(async (tx) => {
          await bumpContentVersion(tx, pageId);
          for (const { blockId, patch, prebuilt } of opaque) await updateBlockRaw(tx, blockId, { ...patch, updatedById: userId }, { bump: false, prebuilt });
        }),
      );
    }
  } catch (error) {
    return contentErrorResult(error);
  }
  if (routed.via === "live" && routed.result.status === "refused") return refusalResult(routed.result.value ?? BLOCK_NOT_FOUND);

  // Fire-and-forget debounced snapshot of the parent page state.
  // One intent per batch — debounce coalesces inserts/updates/deletes.
  if (routed.via === "direct") snapshotPage(prisma, pageId, userId);
  return { data: await pageRowsDTO(prisma, pageId) };
}

// ─── Live document projection (spec 079, task 10) ───────────

export type DocumentProjection =
  /** The rows already say what the document says: nothing written, no version bump. */
  | { status: "unchanged"; version: number }
  | {
      status: "written";
      version: number;
      workspaceId: string;
      created: string[];
      updated: string[];
      deleted: string[];
    }
  /** Another writer changed the page since `expectedVersion`: nothing written. */
  | { status: "conflict"; version: number }
  /** The page is gone or soft-deleted: nothing written. */
  | { status: "deleted" };

/**
 * A row the live document carries without its content (it could not become a
 * document node): the stored row is left exactly as it is, and when the row is
 * gone (deleted, then the node came back) it is created again from `row`, the
 * copy the server read at load. Never built from anything a client sent.
 */
export type OpaqueBlock = {
  id: string;
  /** Null: the server has no copy (a row this page has); the row is kept as stored and, when gone, not made again. */
  opaque: { type: string; content: unknown; props: unknown; direction: string; plainText: string } | null;
};

/**
 * A block of the document. `row`, when given, is the row `toBlockRow` built from exactly this block before the
 * write (a save of the whole page reads each block it was sent once, T076 C1): it is stored as it is.
 */
export type DocumentBlock = CanonicalBlock & { row?: BlockRowData };

export type ProjectedBlock = DocumentBlock | OpaqueBlock;

function isOpaque(block: ProjectedBlock): block is OpaqueBlock {
  return "opaque" in block;
}

/** The table cells in a block's content. */
function tableCellsIn(content: unknown): number {
  let cells = 0;
  const stack: unknown[] = [content];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isRecord(node)) continue;
    if (node["type"] === "tableCell" || node["type"] === "tableHeader") cells++;
    if (Array.isArray(node["content"])) for (const child of node["content"]) stack.push(child);
  }
  return cells;
}

/**
 * A document block as its row holds it (fix round 4 of phases 10-11, item 3). The row builder makes text storable
 * (U+0000 removed, a split surrogate pair rejoined, a lone surrogate replaced), so a block holding such text
 * differs from the row written for it: compared as it is, every pass would write the row again. The block itself
 * when nothing needs cleaning; otherwise what `toBlockRow` stores for it (a block the builder refuses is left as
 * it is: no row holds it, and the write reports it).
 */
function asRowHolds(block: CanonicalBlock): CanonicalBlock {
  const content = storableJson(block.content);
  const props = storableJson(block.props);
  if (content === block.content && props === block.props) return block;
  try {
    const row = toBlockRow({ id: block.id, type: block.type, content, props, direction: block.direction }, { onUnrecognised: "reject" });
    return { id: block.id, type: row.type, content: row.content, props: isRecord(row.props) ? row.props : {}, direction: asDirection(row.direction) };
  } catch (error) {
    if (error instanceof BlockContentError) return block;
    throw error;
  }
}

/**
 * Whether a stored row already holds this document block: compared through its
 * normalised form.
 *
 * The short rows of a row's tables are filled or not by the budget of what the
 * row was read with (a page, a request), so the block may hold either form of
 * the same row, and neither is a change. The row is read first with nothing
 * filled, which costs no more than reading it. Only when that differs and the
 * row has short rows to fill is it read again, filled, with as many fillers as
 * the block has cells: a block that holds the filled form has at least that
 * many, so comparing never costs more than the block that was sent.
 */
function rowHolds(row: PageBlock, documentBlock: CanonicalBlock): boolean {
  const block = asRowHolds(documentBlock);
  const same = (stored: CanonicalBlock): boolean =>
    stored.type === block.type &&
    stored.direction === block.direction &&
    deepEqual(stored.content, block.content) &&
    deepEqual(stored.props, block.props);
  const unfilled = fillerBudget(0);
  if (same(sharingFillers(unfilled, () => normalizeBlock(storedBlockOf(row))))) return true;
  if (unfilled.refused === 0) return false;
  return same(sharingFillers(fillerBudget(tableCellsIn(block.content)), () => normalizeBlock(storedBlockOf(row))));
}

const BOARD_BLOCK_TYPES: ReadonlySet<string> = new Set(["whiteboard", "diagram"]);

/**
 * Writes a page's live document into its rows (the projection), in ONE
 * transaction:
 *  1. the page row is locked (`FOR UPDATE`) before anything is read; a page
 *     that is missing or soft-deleted is `deleted`, a `contentVersion` other
 *     than `expectedVersion` is `conflict`, and nothing is written;
 *  2. the page's rows are read (only this page's: every id below comes from
 *     them or is a create) and compared with `blocks`, each through its
 *     normalised form, so an old-shape row the document did not change is left
 *     alone; an opaque block's row is never compared nor rewritten;
 *  3. nothing is written when no row changes, none is created or deleted, and
 *     the rows the document keeps are in the document's order by the load order
 *     (`position`, `createdAt`, `id`) — tied positions, positions that are not
 *     0..n-1 and rows with a parent are all "in order" then;
 *  4. otherwise: changed rows are rebuilt with `toBlockRow` (reject mode; a
 *     rejection throws `BlockContentError` and rolls back), their pre-images
 *     saved when not canonical, every row of the document is put at its index
 *     (positions 0..n-1, `parentBlockId` null: one row is one top-level node),
 *     rows whose id left the document are deleted, new ids are created (an
 *     opaque one from its server copy), a new whiteboard/diagram row is linked
 *     back to its board when the board's home is this page in this page's
 *     workspace and it has no home block, and `contentVersion` is bumped once.
 *
 * `actorId` becomes `updatedById` of changed rows and `createdById` of new ones
 * (the page owner when it is null). `signers` names somebody else for single blocks (`signersOfForms`).
 */
export async function projectDocumentBlocks(
  prisma: PrismaClient,
  pageId: string,
  input: { expectedVersion: number; blocks: ProjectedBlock[]; actorId: string | null; signers?: ReadonlyMap<string, string> },
): Promise<DocumentProjection> {
  const ids = input.blocks.map((block) => block.id);
  if (new Set(ids).size !== ids.length || ids.some((id) => typeof id !== "string" || id === "")) {
    throw new Error("projectDocumentBlocks: every block needs its own id");
  }

  return prisma.$transaction(async (tx): Promise<DocumentProjection> => {
    const locked = await tx.$queryRaw<Array<{ contentVersion: number; deletedAt: Date | null; workspaceId: string; ownerId: string }>>`
      SELECT "contentVersion", "deletedAt", "workspaceId", "ownerId" FROM "Page" WHERE "id" = ${pageId} FOR UPDATE`;
    const page = locked[0];
    if (!page || page.deletedAt !== null) return { status: "deleted" };
    if (page.contentVersion !== input.expectedVersion) return { status: "conflict", version: page.contentVersion };

    const stored = await tx.pageBlock.findMany({ where: { pageId } });
    const byId = new Map(stored.map((row) => [row.id, row]));
    // An opaque block with no server copy whose row is gone has nothing to write: it is not part of the rows.
    const blocks = input.blocks.filter((block) => !(isOpaque(block) && block.opaque === null && !byId.has(block.id)));
    const inDocument = new Set(blocks.map((block) => block.id));

    const creates: Array<{ block: DocumentBlock; index: number }> = [];
    const restores: Array<{ block: OpaqueBlock & { opaque: NonNullable<OpaqueBlock["opaque"]> }; index: number }> = [];
    const rewrites: Array<{ block: DocumentBlock; row: PageBlock; index: number }> = [];
    const kept: Array<{ row: PageBlock; index: number }> = [];
    blocks.forEach((block, index) => {
      const row = byId.get(block.id);
      if (!row) {
        if (!isOpaque(block)) creates.push({ block, index });
        else if (block.opaque !== null) restores.push({ block: { id: block.id, opaque: block.opaque }, index });
        return;
      }
      if (isOpaque(block) || rowHolds(row, block)) kept.push({ row, index });
      else rewrites.push({ block, row, index });
    });
    const deletes = stored.filter((row) => !inDocument.has(row.id)).map((row) => row.id);

    const documentOrder = blocks.filter((block) => byId.has(block.id)).map((block) => block.id);
    const loadedOrder = stored.filter((row) => inDocument.has(row.id)).sort(loadOrder).map((row) => row.id);
    const inOrder = documentOrder.every((id, i) => loadedOrder[i] === id);

    if (creates.length === 0 && restores.length === 0 && rewrites.length === 0 && deletes.length === 0 && inOrder) {
      return { status: "unchanged", version: page.contentVersion };
    }

    // Every row is built before anything is written; a row built before the write is not built again.
    const build = (block: DocumentBlock): BlockRowData =>
      block.row ??
      toBlockRow(
        { id: block.id, type: block.type, content: block.content, props: block.props, direction: block.direction },
        { onUnrecognised: "reject" },
      );
    // A row holds its block as the document holds it: a table the document has short is stored short. Whoever made
    // the blocks filled what their budget allowed (the save route, a page read); nothing is filled here, so the
    // rows and the document stay the same and the next pass finds nothing changed.
    const { rewritten, created } = sharingFillers(fillerBudget(0), () => ({
      rewritten: rewrites.map((item) => ({ ...item, data: build(item.block) })),
      created: creates.map((item) => ({ ...item, data: build(item.block) })),
    }));

    const version = await bumpContentVersion(tx, pageId);
    await saveLegacyPreImages(tx, rewrites.map((item) => item.row));

    // Updates first: a row that stays loses its parent before any parent is deleted (no cascade).
    for (const { row, index, data } of rewritten) {
      const signer = input.signers?.get(row.id) ?? input.actorId;
      await tx.pageBlock.update({
        where: { id: row.id, pageId },
        data: {
          type: data.type,
          content: data.content,
          props: data.props,
          direction: data.direction,
          plainText: data.plainText,
          position: index,
          parentBlockId: null,
          ...(signer !== null && { updatedById: signer }),
        },
      });
    }
    for (const { row, index } of kept) {
      if (row.position === index && row.parentBlockId === null) continue;
      await tx.pageBlock.update({ where: { id: row.id, pageId }, data: { position: index, parentBlockId: null } });
    }
    if (deletes.length > 0) await tx.pageBlock.deleteMany({ where: { pageId, id: { in: deletes } } });
    const createdById = input.actorId ?? page.ownerId;
    if (created.length > 0 || restores.length > 0) {
      await tx.pageBlock.createMany({
        data: [
          ...created.map(({ block, index, data }) => ({
            id: block.id,
            pageId,
            parentBlockId: null,
            type: data.type,
            content: data.content,
            props: data.props,
            position: index,
            direction: data.direction,
            plainText: data.plainText,
            createdById: input.signers?.get(block.id) ?? createdById,
          })),
          // The server's own copy of a row it could not turn into a node, exactly as it was stored.
          ...restores.map(({ block, index }) => ({
            id: block.id,
            pageId,
            parentBlockId: null,
            type: block.opaque.type,
            content: block.opaque.content === null ? Prisma.JsonNull : (block.opaque.content as Prisma.InputJsonValue),
            props: block.opaque.props === null ? Prisma.JsonNull : (block.opaque.props as Prisma.InputJsonValue),
            position: index,
            direction: block.opaque.direction,
            plainText: block.opaque.plainText,
            createdById,
          })),
        ],
      });
    }

    // A board whose home block was deleted and is now back (delete then undo) is linked again.
    for (const { block } of created) {
      const boardId = block.props["whiteboardId"];
      if (!BOARD_BLOCK_TYPES.has(block.type) || typeof boardId !== "string" || boardId === "") continue;
      await tx.whiteboard.updateMany({
        where: { id: boardId, homePageId: pageId, workspaceId: page.workspaceId, homeBlockId: null },
        data: { homeBlockId: block.id },
      });
    }

    return {
      status: "written",
      version,
      workspaceId: page.workspaceId,
      created: [...created.map(({ block }) => block.id), ...restores.map(({ block }) => block.id)],
      updated: rewritten.map(({ row }) => row.id),
      deleted: deletes,
    };
  });
}
