/**
 * Conversion of existing pages to the canonical block format (spec 079,
 * T050–T053; research.md R-C1–R-C4, R-C6, R-C8, R-B2, R-B10, R-B12).
 *
 *   npx tsx apps/api/src/scripts/convert-page-blocks.ts --report | --apply [--page <id>]
 *
 * `--report` reads every page, plans its conversion and checks it, and writes
 * nothing (no database row, no Redis key). `--apply` converts page by page,
 * one transaction per page, and can be run again at any time: a converted page
 * plans no change, and a page that was stopped, refused or skipped is either
 * exactly as it was or fully converted.
 *
 * Per page (apply):
 *  1. The page's live fence `page-live:<pageId>` is taken by this process
 *     (`acquireFence`, set-if-absent). Held by someone else = the page is open
 *     live: it is skipped and listed (rerun later). While this process holds
 *     it, no live document can open on the page and the save route answers
 *     `PAGE_LIVE_SESSION` (retried by the editor).
 *  2. The page's rows are read in the load order and planned: every row is
 *     normalised as a stored row (`normalizeBlock`, or `opts.normalize` in
 *     tests: what `main` shows stays, research.md R-C10), a paragraph holding
 *     a whole document is split into one typed row per block (R-C8), and each
 *     is built with `toBlockRow` and checked against an independent reading of
 *     its raw JSON (`page-conversion-checks.ts`). Any failure leaves the whole
 *     page as it is. A page whose rows are all canonical already is not
 *     written at all, whatever its positions (a re-run leaves pages people
 *     have edited since alone).
 *  3. A page whose saved live state (`PageCollabState`) would be loaded and
 *     holds edits its rows do not (a crash before a projection) is skipped and
 *     listed: converting would make that state unusable and lose them.
 *  4. One transaction: the page row is locked; when its `contentVersion` moved
 *     since the read (any writer: REST, assistant, projection) the page is
 *     skipped and listed; otherwise the version is bumped (the page and every
 *     row keep their `updatedAt`: a conversion is not an edit), the original
 *     of every row whose content is rewritten is copied to `PageBlockLegacy`
 *     (a canonical row only moved gets a "moved" marker, a split row a
 *     "split" marker), the rows are written through the block service's raw
 *     writers, read back and compared with the plan, and the fence is renewed
 *     (a Redis that does not answer within its timeout rolls the page back).
 *  5. The fence is released.
 *
 * Output: stderr first names the database (host and name) and Redis (host and
 * db number) it uses, never credentials, then one line per page (id and
 * outcome); stdout holds a JSON summary and a per-type table. Ids, block types,
 * counts and check names only — never text, titles or link targets, also not
 * in failure details or errors (an error is reported by its class). Exit code
 * 1 when any row failed a check or a page met an error; 0 otherwise, also
 * when pages were skipped to be converted by a later run.
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient, type PageBlock } from "@prisma/client";
import { Redis } from "ioredis";
import * as Y from "yjs";
import {
  ISLAND_BLOCK_TYPES,
  LEGACY_TYPE_RENAMES,
  TEXT_BLOCK_TYPES,
  deepEqual,
  docToYDoc,
  fillerBudget,
  inspectBlock,
  normalizeBlock,
  sharingFillers,
  yDocIsEmpty,
  yDocToDoc,
  type CanonicalBlock,
  type StoredBlock,
} from "@axon/page-doc";
import { BLOCK_LOAD_ORDER } from "../services/page/block-order.js";
import { BlockContentError, bumpContentVersion, toBlockRow, type BlockRowData } from "../services/page/page-block-row.js";
import {
  createBlocksRaw,
  saveOriginalRows,
  saveMoveMarkers,
  saveSplitMarkers,
  updateBlockRaw,
  type RawBlockInput,
  type SplitMarker,
} from "../services/page/page-block.service.js";
import { errorClass, newServerBlockId, rowsToDocument } from "../services/page/live/projection.js";
import { acquireFence, releaseFence, renewFence, type FenceOptions } from "../services/page/live/fence.js";
import { documentChildren, splitParts, type SplitPart as DocumentSplitPart } from "../services/page/document-rows.js";
import {
  LINK_TARGET,
  canonicalListItems,
  documentDifference,
  islandDifference,
  isTextType,
  mediaName,
  nestedDifference,
  propsDifference,
  readCanonicalText,
  readStoredText,
  sameJson,
  storedListItems,
  storedTypeName,
  textDifference,
} from "./page-conversion-checks.js";

// ─── Results ─────────────────────────────────────────────────────────────────

export type ConversionCheck = "text" | "nested" | "island" | "count" | "order" | "unrecognised";
export type ConversionFailure = { blockId: string; check: ConversionCheck; detail: string };
/** Why a page was left for a later run: open live, written meanwhile, saved live state not in its rows, gone, or an error. */
export type ConversionSkip = "live" | "changed" | "live_state" | "missing" | "error";
export type TypeCounts = { rows: number; alreadyCanonical: number; converted: number; failures: number };

export type PageConversionResult = {
  pageId: string;
  /** Rows of the page before the conversion. */
  rows: number;
  /**
   * Rows whose stored type, content, props or direction are (report: would be)
   * rewritten, split rows included. 0 for a page that failed or was skipped, as
   * are `moved`, `split`, `splitRowsAdded`, `renamed` and the per-type counts of
   * what changes on screen: they count what is converted.
   */
  converted: number;
  /** Rows already in the canonical format. */
  alreadyCanonical: number;
  /** Per legacy type name, rows renamed (T050: the six seed types). */
  renamed: Record<string, number>;
  failures: ConversionFailure[];
  /** converted / unchanged (nothing to write) / would_convert (report) / failed (a check) / skipped (see `skipped`). */
  status: "converted" | "filled" | "unchanged" | "would_convert" | "would_fill" | "failed" | "skipped";
  skipped: ConversionSkip | null;
  /** The class of the error when `skipped` is "error"; never its message. */
  error: string | null;
  /** Canonical rows of a page being converted that only get a position, a cleared parent or their `plainText`. */
  moved: number;
  /** Paragraph rows split into several rows (uploads, or a whole document: T053, fix round 1 C3). */
  split: number;
  /** Rows those splits added (the only growth of the row count). */
  splitRowsAdded: number;
  /** Rows already canonical whose `plainText` is not filled, on a page that is otherwise unchanged (left as they are, I1). */
  plainTextMissing: number;
  /** Of those, rows whose `plainText` this run wrote (and nothing else: fix round 2, N3). */
  plainTextFilled: number;
  /** Per block type, stored paragraphs whose Markdown escapes hide a backslash, as main's Markdown does (fix round 2, N2). */
  paragraphEscapes: Record<string, number>;
  /** Per block type, rows with a stored `checked: true` (`{text, checked}` or `props.checked`) that reads unchecked, as main shows it. */
  checkedFlags: Record<string, number>;
  /** Their ids (the flag stops counting whatever the page's outcome; assistants read it today). */
  checkedFlagRows: string[];
  /** Per block type, text rows that gain inline formatting: Markdown markers interpreted (R-B1, R-C2). */
  inlineMarkers: Record<string, number>;
  /** Per block type, text rows with a line that begins with a block marker, kept literal (R-C3). */
  blockMarkers: Record<string, number>;
  /** Per block type, list rows whose text becomes several items, one per line (fix round 1, C1). */
  listSplits: Record<string, number>;
  /** Per block type, paragraph rows holding a whole document split into rows (C3, T053). */
  documentSplits: Record<string, number>;
  /**
   * The ids of the paragraph rows holding a whole document, whatever the page's outcome (T107): until its page is
   * converted, the new editor shows such a row as lines, so T078 lists these pages and T088 converts them first.
   */
  documentRows: string[];
  /** Per block type, rows whose stored text holds a backslash that is kept as `main` shows it (C2). */
  keptBackslashes: Record<string, number>;
  byType: Record<string, TypeCounts>;
};

export type ConvertOptions = {
  /** Default `normalizeBlock`. Exists so a test can make one row fail a check (T051). */
  normalize?: (row: StoredBlock) => CanonicalBlock;
  /** Apply mode: take the page's live fence for the duration (the command line always passes it). */
  fence?: { redis: Redis; processId: string };
  /** Test hook, called after each step of an apply ("read", "planned", "locked", "bumped", "originals", "row:<n>", "created", "markers", "verified", "fence"). */
  onStep?: (step: string) => void | Promise<void>;
};

// ─── Type names in the output ────────────────────────────────────────────────

const KNOWN_TYPES: ReadonlySet<string> = new Set([...TEXT_BLOCK_TYPES, ...ISLAND_BLOCK_TYPES, ...Object.keys(LEGACY_TYPE_RENAMES)]);

/** A block type as the output may name it: a type of the format, else "(other)" (a stored type name is not ours to print). */
function shownType(type: string): string {
  return KNOWN_TYPES.has(type) ? type : "(other)";
}

function bump(counts: Record<string, number>, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by;
}

/** A page that failed or was skipped converts nothing: only its rows, canonical rows and failures are counted. */
function countNothingConverted(result: PageConversionResult): void {
  result.converted = 0;
  result.moved = 0;
  result.split = 0;
  result.splitRowsAdded = 0;
  result.renamed = {};
  result.inlineMarkers = {};
  result.blockMarkers = {};
  result.listSplits = {};
  result.documentSplits = {};
  result.keptBackslashes = {};
  result.paragraphEscapes = {};
  for (const counts of Object.values(result.byType)) counts.converted = 0;
}

function emptyResult(pageId: string): PageConversionResult {
  return {
    pageId,
    rows: 0,
    converted: 0,
    alreadyCanonical: 0,
    renamed: {},
    failures: [],
    status: "unchanged",
    skipped: null,
    error: null,
    moved: 0,
    split: 0,
    splitRowsAdded: 0,
    plainTextMissing: 0,
    plainTextFilled: 0,
    paragraphEscapes: {},
    checkedFlags: {},
    checkedFlagRows: [],
    inlineMarkers: {},
    blockMarkers: {},
    listSplits: {},
    documentSplits: {},
    documentRows: [],
    keptBackslashes: {},
    byType: {},
  };
}

// ─── Planning ────────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function storedOf(row: PageBlock): StoredBlock {
  return { id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction };
}

/** One row as it will be after the conversion. */
type Planned = {
  id: string;
  /** The row it comes from (a split part beyond the first comes from the paragraph it was split from). */
  source: PageBlock;
  /** A row a split creates. */
  isNew: boolean;
  /** The split part number (0 for the row that keeps the original id). */
  part: number;
  /** Type, content, props or direction are rewritten (else only position, parent and `plainText`). */
  contentChange: boolean;
  data: BlockRowData;
  position: number;
  /** Anything about the stored row changes. */
  changed: boolean;
  /** Only `plainText` is written (a page whose rows are all canonical: fix round 2, N3). */
  fill?: boolean;
};

type Plan = { planned: Planned[]; failures: ConversionFailure[]; splitRowsAdded: number };

class PlanFailure extends Error {
  constructor(readonly failure: ConversionFailure) {
    super(failure.check);
    this.name = "PlanFailure";
  }
}

function fail(blockId: string, check: ConversionCheck, detail: string): never {
  throw new PlanFailure({ blockId, check, detail });
}

/** The row built for storage from a normalised block; refused content is a failure (R-B4, R-B12). */
function built(blockId: string, block: CanonicalBlock): BlockRowData {
  try {
    return toBlockRow({ id: blockId, type: block.type, content: block.content, props: block.props, direction: block.direction }, { onUnrecognised: "reject" });
  } catch (error) {
    if (error instanceof BlockContentError) fail(blockId, "unrecognised", "the converted block cannot be stored");
    throw error;
  }
}

/** The checks of one rewritten block against the row it comes from (R-C2, R-C3; T051; fix round 1 C1). */
function check(raw: StoredBlock, data: BlockRowData, canonical: CanonicalBlock): void {
  const storedType = storedTypeName(raw.type);
  if (data.type !== storedType) fail(raw.id, isTextType(storedType) ? "text" : "island", "the block type changed");
  if (isTextType(storedType)) {
    const text = textDifference(readStoredText(raw), readCanonicalText(data));
    if (text !== null) fail(raw.id, "text", text);
    const props = propsDifference(storedType, raw.props, data.props);
    if (props !== null) fail(raw.id, "text", props);
    if (storedType === "toggle" || storedType === "columnList") {
      const nested = nestedDifference(storedType, raw.content, data.content);
      if (nested !== null) fail(raw.id, "nested", nested);
    }
    const items = storedListItems(raw);
    if (items !== null && items !== canonicalListItems(data)) {
      fail(raw.id, "nested", `list items differ (${items} before, ${canonicalListItems(data)} after)`);
    }
  } else {
    const island = islandDifference(raw, data);
    if (island !== null) fail(raw.id, "island", island);
  }
  // What is stored is what was checked: the normalised block must survive the row builder unchanged.
  if (!deepEqual(data.content, canonical.content ?? {}) || !deepEqual(data.props, canonical.props) || data.type !== canonical.type) {
    fail(raw.id, "unrecognised", "the stored form differs from the checked form");
  }
}

// ─── A paragraph that holds a whole document: one row per block (T053, fix round 1 C3) ─
// The split itself is shared with the writers that copy stored rows (services/page/document-rows.ts, T107).

type SplitPart = DocumentSplitPart<StoredBlock>;

/** The checks of one split part: text parts as text, uploads by their file reference. */
function checkPart(source: string, part: SplitPart, data: BlockRowData): void {
  if (part.kind === "text") {
    const diff = textDifference(readStoredText(part.raw), readCanonicalText(data));
    if (diff !== null) fail(source, "text", diff);
    return;
  }
  const attrs = part.attrs ?? {};
  if (part.kind === "image") {
    if (data.type !== "image" || !deepEqual(data.props, { ...(part.raw.props as Rec), width: null })) fail(source, "text", "an uploaded image is not kept whole");
    return;
  }
  const src = typeof attrs["src"] === "string" ? attrs["src"] : "";
  const reading = readCanonicalText(data);
  if (data.type !== "paragraph" || reading.text !== mediaName(attrs) || reading.hrefs.length !== 1 || reading.hrefs[0] !== src || !LINK_TARGET.test(src)) {
    fail(source, "text", "an uploaded file is not kept as a link to it");
  }
}

/** Whether a stored row carries a `checked: true` that the stored reading drops (`{text, checked}` content or `props.checked`). */
function carriesCheckedFlag(row: PageBlock): boolean {
  const content = row.content;
  const inContent = isRec(content) && content["type"] === undefined && content["checked"] === true;
  return inContent || (isRec(row.props) && row.props["checked"] === true);
}

function planPage(
  rows: PageBlock[],
  normalize: (row: StoredBlock) => CanonicalBlock,
  result: PageConversionResult,
  newId: () => string,
  syncedSources: ReadonlySet<string>,
): Plan {
  const planned: Planned[] = [];
  const failures: ConversionFailure[] = [];
  let splitRowsAdded = 0;
  // One page, one budget of table filler cells: the outcome does not depend on the other pages.
  sharingFillers(fillerBudget(), () => {
    for (const row of rows) {
      const raw = storedOf(row);
      const storedType = typeof row.type === "string" ? storedTypeName(row.type) : "";
      const shown = shownType(storedType);
      const counts = (result.byType[shown] ??= { rows: 0, alreadyCanonical: 0, converted: 0, failures: 0 });
      counts.rows += 1;
      try {
        if (typeof row.type !== "string" || row.type === "") fail(row.id, "unrecognised", "the row has no type");
        const inspected = inspectBlock(raw);
        if (inspected.unrecognised) {
          // Styles with no mark are named (BlockNote style names only, anything else "(other)"): never content.
          const styles = inspected.unmarkedStyles.length > 0 ? ` (styles with no mark: ${inspected.unmarkedStyles.join(", ")})` : "";
          fail(row.id, "unrecognised", `${inspected.schemaOnly ? "content the page schema cannot hold" : "content that matches no stored shape"}${styles}`);
        }
        if (isTextType(storedType)) {
          const reading = readStoredText(raw);
          if (reading.interpreted) bump(result.inlineMarkers, shown);
          if (reading.blockMarker) bump(result.blockMarkers, shown);
          if (reading.keptBackslash) bump(result.keptBackslashes, shown);
          if (reading.hiddenBackslash) bump(result.paragraphEscapes, shown);
          const items = storedListItems(raw);
          if (items !== null && items > 1 && (typeof raw.content === "string" || (isRec(raw.content) && typeof raw.content["text"] === "string"))) {
            bump(result.listSplits, shown);
          }
        }
        if (storedType !== row.type) bump(result.renamed, shownType(row.type));
        if (carriesCheckedFlag(row)) {
          bump(result.checkedFlags, shown);
          result.checkedFlagRows.push(row.id);
        }

        const children = documentChildren(raw);
        if (children) result.documentRows.push(row.id);
        if (children) {
          // A synced block names this row as its source; split, the other blocks would stay behind (fix round 2, N4).
          if (syncedSources.has(row.id)) fail(row.id, "count", "a row to split is the source of a synced block");
          if (isRec(row.props) && Object.keys(row.props).length > 0) fail(row.id, "unrecognised", "a paragraph document to split carries props");
          const parts = splitParts(raw, children);
          // Every part is checked before any is planned: a row splits whole or not at all.
          const planParts: Planned[] = parts.map((part, index) => {
            const id = index === 0 ? row.id : newId();
            if (inspectBlock({ ...part.raw, id }).unrecognised) fail(row.id, "unrecognised", "a part of the split cannot be held");
            const canonical = normalize({ ...part.raw, id });
            const data = built(row.id, canonical);
            checkPart(row.id, part, data);
            return { id, source: row, isNew: index > 0, part: index, contentChange: true, data, position: -1, changed: true };
          });
          // The whole document against all its rows: block kinds, text, links and uploads (independent reading).
          const whole = documentDifference(
            raw,
            planParts.map((p, i) => {
              const part = parts[i] as SplitPart;
              const src = part.attrs && typeof part.attrs["src"] === "string" ? part.attrs["src"] : "";
              return { type: p.data.type, content: p.data.content, props: p.data.props, ...(part.kind === "text" ? {} : { upload: src }) };
            }),
          );
          if (whole !== null) fail(row.id, whole.startsWith("block kinds") ? "count" : "text", whole);
          planned.push(...planParts);
          result.split += 1;
          bump(result.documentSplits, shown);
          splitRowsAdded += parts.length - 1;
          counts.converted += 1;
          continue;
        }

        const canonical = normalize(raw);
        if (canonical.id !== row.id) fail(row.id, "order", "the block id changed");
        const data = built(row.id, canonical);
        const contentChange = !(
          canonical.type === row.type &&
          sameJson(canonical.content, row.content) &&
          sameJson(canonical.props, row.props) &&
          canonical.direction === row.direction
        );
        if (contentChange) {
          check(raw, data, canonical);
          counts.converted += 1;
        } else {
          counts.alreadyCanonical += 1;
        }
        planned.push({ id: row.id, source: row, isNew: false, part: 0, contentChange, data, position: -1, changed: true });
      } catch (error) {
        if (!(error instanceof PlanFailure)) throw error;
        failures.push(error.failure);
        counts.failures += 1;
      }
    }
  });
  // A page whose rows are all canonical already is left as it is, whatever its positions (I1): a re-run
  // writes nothing on a converted page people have edited since. Only a page with a row to rewrite is
  // put at positions 0..n-1 with no parents and every plainText filled.
  const converting = planned.some((p) => p.contentChange);
  planned.forEach((p, index) => {
    p.position = index;
    if (!p.contentChange && !p.isNew) {
      const r = p.source;
      const stale = r.plainText !== p.data.plainText;
      if (!converting && stale) result.plainTextMissing += 1;
      p.changed = converting && (r.position !== index || r.parentBlockId !== null || stale);
      // On a page with nothing to convert, a row's search text is still filled, and nothing else (N3).
      p.fill = !converting && stale;
    }
  });
  return { planned, failures, splitRowsAdded };
}

// ─── The saved live state ────────────────────────────────────────────────────

/**
 * Whether the page's `PageCollabState` would be loaded by the next live open
 * (the registry's rule: epoch set, saved at this content version, decodes to a
 * non-empty document) and holds a document other than the one its rows make:
 * edits a crash left unprojected. Converting the page would bump the version
 * and the state would then be discarded with those edits.
 */
async function savedStateHoldsUnstoredEdits(prisma: PrismaClient, pageId: string, version: number, rows: PageBlock[]): Promise<boolean> {
  const state = await prisma.pageCollabState.findUnique({ where: { pageId } });
  if (!state || state.epoch === "" || state.projectedVersion !== version) return false;
  const saved = new Y.Doc();
  try {
    Y.applyUpdate(saved, new Uint8Array(state.state));
  } catch {
    return false; // the registry cannot load it either
  }
  if (yDocIsEmpty(saved)) return false;
  try {
    const fromRows = rowsToDocument(
      rows.map((r) => ({ ...storedOf(r), plainText: r.plainText })),
      () => undefined,
    ).doc;
    return !deepEqual(yDocToDoc(saved), yDocToDoc(docToYDoc(fromRows)));
  } catch {
    return true; // cannot tell: leave it
  }
}

// ─── One page ────────────────────────────────────────────────────────────────

class SkipPage extends Error {
  constructor(readonly reason: ConversionSkip) {
    super(reason);
    this.name = "SkipPage";
  }
}

class VerifyFailure extends Error {
  constructor(readonly failures: ConversionFailure[]) {
    super("verify");
    this.name = "VerifyFailure";
  }
}

const FENCE_RENEW_EVERY_ROWS = 50;
const TRANSACTION_TIMEOUT_MS = 120_000;

function fenceOptions(): FenceOptions {
  return {
    schedule: (run, afterMs) => {
      const timer = setTimeout(run, afterMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
  };
}

/**
 * Renews the page's fence to a full lease, or stops the page: taken by another
 * process = open live (rerun later); Redis silent or failing within the fence
 * timeout = an error. Either way the transaction rolls back (I4).
 */
async function keepFence(fence: { redis: Redis; processId: string }, pageId: string): Promise<void> {
  const answer = await renewFence(fence.redis, pageId, fence.processId, fenceOptions());
  if (answer === "lost") throw new SkipPage("live");
  if (answer === "error") throw new Error("fence unavailable");
}

/**
 * Writes `plainText` of a page whose rows are all canonical (fix round 2, N3),
 * under the page lock and the fence like any write, and nothing else: no
 * version change (what anyone sees does not change), no `updatedAt`, no
 * position, no kept original. A version that moved since the read leaves the
 * page for the re-run.
 */
async function fillPlainText(
  prisma: PrismaClient,
  pageId: string,
  readVersion: number,
  fills: Planned[],
  fence: { redis: Redis; processId: string } | undefined,
  step: (name: string) => Promise<void>,
): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ contentVersion: number }>>`
        SELECT "contentVersion" FROM "Page" WHERE "id" = ${pageId} FOR UPDATE`;
      if (!locked[0]) throw new SkipPage("missing");
      if (locked[0].contentVersion !== readVersion) throw new SkipPage("changed");
      await step("locked");
      let written = 0;
      for (const p of fills) {
        await updateBlockRaw(tx, p.id, { updatedAt: p.source.updatedAt }, { bump: false, derivedOnly: true });
        written += 1;
        await step(`row:${written}`);
      }
      const stored = await tx.pageBlock.findMany({ where: { id: { in: fills.map((p) => p.id) } } });
      const byId = new Map(stored.map((r) => [r.id, r]));
      const mismatches: ConversionFailure[] = [];
      for (const p of fills) {
        const r = byId.get(p.id);
        const s = p.source;
        const same =
          r !== undefined &&
          r.plainText === p.data.plainText &&
          r.type === s.type &&
          deepEqual(r.content, s.content) &&
          deepEqual(r.props, s.props) &&
          r.direction === s.direction &&
          r.position === s.position &&
          r.parentBlockId === s.parentBlockId &&
          r.updatedAt.getTime() === s.updatedAt.getTime();
        if (!same) mismatches.push({ blockId: p.id, check: "order", detail: "the row was not filled as planned" });
      }
      if (mismatches.length > 0) throw new VerifyFailure(mismatches);
      await step("verified");
      if (fence) {
        await keepFence(fence, pageId);
        await step("fence");
      }
    },
    { timeout: TRANSACTION_TIMEOUT_MS, maxWait: 10_000 },
  );
}

/** The rows written are the rows planned, in order, with nothing else on the page. */
function verify(planned: Planned[], rows: PageBlock[]): ConversionFailure[] {
  if (rows.length !== planned.length) return [{ blockId: "", check: "count", detail: `${rows.length} rows stored, ${planned.length} planned` }];
  const failures: ConversionFailure[] = [];
  rows.forEach((row, i) => {
    const p = planned[i] as Planned;
    if (row.id !== p.id) {
      failures.push({ blockId: p.source.id, check: "order", detail: `row ${i} is not the planned block` });
      return;
    }
    if (row.position !== i || row.parentBlockId !== null) {
      failures.push({ blockId: row.id, check: "order", detail: `row ${i} is not at its position` });
      return;
    }
    if (row.updatedAt.getTime() !== p.source.updatedAt.getTime()) {
      failures.push({ blockId: p.source.id, check: "order", detail: `row ${i} lost the time it was last edited` });
      return;
    }
    const expected = p.contentChange ? p.data : { ...p.data, type: p.source.type, content: p.source.content, props: p.source.props, direction: p.source.direction };
    const same =
      row.type === expected.type &&
      deepEqual(row.content, expected.content) &&
      deepEqual(row.props, expected.props) &&
      row.direction === expected.direction &&
      row.plainText === p.data.plainText;
    if (!same) {
      failures.push({ blockId: p.source.id, check: isTextType(storedTypeName(p.source.type)) ? "text" : "island", detail: `row ${i} was not stored as checked` });
    }
  });
  return failures;
}

/**
 * Plans, checks and (apply) converts one page; see the file comment. Never
 * throws for a page: a check that fails, a page skipped and an error are all
 * in the result (an error by its class only).
 */
export async function convertPage(
  prisma: PrismaClient,
  pageId: string,
  mode: "report" | "apply",
  opts: ConvertOptions = {},
): Promise<PageConversionResult> {
  const result = emptyResult(pageId);
  const normalize = opts.normalize ?? normalizeBlock;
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
    result.rows = rows.length;
    await step("read");

    const synced = await prisma.syncedBlockRef.findMany({ where: { canonicalBlockId: { in: rows.map((r) => r.id) } }, select: { canonicalBlockId: true } });
    const plan = planPage(rows, normalize, result, newServerBlockId, new Set(synced.map((s) => s.canonicalBlockId)));
    result.failures = plan.failures;
    for (const counts of Object.values(result.byType)) {
      result.converted += counts.converted;
      result.alreadyCanonical += counts.alreadyCanonical;
    }
    result.moved = plan.planned.filter((p) => !p.contentChange && p.changed).length;
    result.splitRowsAdded = plan.splitRowsAdded;
    await step("planned");

    if (plan.failures.length > 0) {
      result.status = "failed";
      countNothingConverted(result);
      return result;
    }
    const writes = plan.planned.filter((p) => p.changed);
    const fills = plan.planned.filter((p) => p.fill === true);
    if (writes.length === 0 && fills.length > 0) {
      if (mode === "report") {
        result.status = "would_fill";
        return result;
      }
      await fillPlainText(prisma, pageId, page.contentVersion, fills, fence, step);
      result.plainTextFilled = fills.length;
      result.status = "filled";
      return result;
    }
    if (writes.length === 0) {
      result.status = "unchanged";
      return result;
    }
    if (mode === "report") {
      result.status = "would_convert";
      return result;
    }

    if (await savedStateHoldsUnstoredEdits(prisma, pageId, page.contentVersion, rows)) throw new SkipPage("live_state");

    await prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ contentVersion: number; updatedAt: Date }>>`
          SELECT "contentVersion", "updatedAt" FROM "Page" WHERE "id" = ${pageId} FOR UPDATE`;
        if (!locked[0]) throw new SkipPage("missing");
        // Any writer bumps the version under this lock: a moved version is a write since the read.
        if (locked[0].contentVersion !== page.contentVersion) throw new SkipPage("changed");
        await step("locked");
        await bumpContentVersion(tx, pageId);
        // A conversion is not an edit: the page keeps the time it was last edited (I3).
        await tx.page.update({ where: { id: pageId }, data: { updatedAt: locked[0].updatedAt }, select: { id: true } });
        await step("bumped");

        // A rewritten row keeps its whole original; a canonical row that only moves, where it was (I1).
        const rewritten = [...new Map(writes.filter((p) => !p.isNew && p.contentChange).map((p) => [p.source.id, p.source])).values()];
        await saveOriginalRows(tx, rewritten);
        await saveMoveMarkers(tx, writes.filter((p) => !p.isNew && !p.contentChange).map((p) => p.source));
        await step("originals");

        let written = 0;
        for (const p of writes) {
          if (p.isNew) continue;
          if (p.contentChange) {
            await updateBlockRaw(
              tx,
              p.id,
              {
                type: p.data.type,
                content: p.data.content,
                props: p.data.props,
                direction: p.data.direction,
                position: p.position,
                parentBlockId: null,
                updatedAt: p.source.updatedAt,
              },
              { bump: false, onUnrecognised: "reject" },
            );
          } else {
            await updateBlockRaw(tx, p.id, { position: p.position, parentBlockId: null, updatedAt: p.source.updatedAt }, { bump: false, derivedOnly: true });
          }
          written += 1;
          await step(`row:${written}`);
          if (fence && written % FENCE_RENEW_EVERY_ROWS === 0) {
            await keepFence(fence, pageId);
          }
        }

        const created = writes.filter((p) => p.isNew);
        if (created.length > 0) {
          const inputs: RawBlockInput[] = created.map((p) => ({
            id: p.id,
            type: p.data.type,
            content: p.data.content,
            props: p.data.props,
            direction: p.data.direction,
            position: p.position,
            parentBlockId: null,
            createdById: p.source.createdById,
            updatedById: p.source.updatedById,
            createdAt: p.source.createdAt,
            updatedAt: p.source.updatedAt,
          }));
          await createBlocksRaw(tx, pageId, inputs, null, { bump: false, onUnrecognised: "reject" });
          await step("created");
          const markers: SplitMarker[] = created.map((p) => ({ blockId: p.id, pageId, splitFrom: p.source.id, part: p.part }));
          await saveSplitMarkers(tx, markers);
          await step("markers");
        }

        const splitSources = [...new Set(created.map((p) => p.source.id))];
        if (splitSources.length > 0 && (await tx.syncedBlockRef.count({ where: { canonicalBlockId: { in: splitSources } } })) > 0) {
          throw new VerifyFailure(splitSources.map((id) => ({ blockId: id, check: "count", detail: "a row to split is the source of a synced block" })));
        }
        const stored = await tx.pageBlock.findMany({ where: { pageId }, orderBy: BLOCK_LOAD_ORDER });
        const mismatches = verify(plan.planned, stored);
        if (mismatches.length > 0) throw new VerifyFailure(mismatches);
        await step("verified");

        if (fence) {
          // The commit follows at once: the fence must still be ours, renewed to a full lease now. A Redis
          // that does not answer within the fence timeout is "error": the page rolls back (I4).
          await keepFence(fence, pageId);
          await step("fence");
        }
      },
      { timeout: TRANSACTION_TIMEOUT_MS, maxWait: 10_000 },
    );
    result.status = "converted";
    return result;
  } catch (error) {
    countNothingConverted(result);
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

// ─── Every page ──────────────────────────────────────────────────────────────

export type ConversionSummary = {
  mode: "report" | "apply";
  pages: number;
  pagesConverted: number;
  pagesUnchanged: number;
  pagesWouldConvert: number;
  /** Pages whose rows were all canonical and only got their `plainText` (report: would). */
  pagesFilled: number;
  pagesWouldFill: number;
  pagesFailed: number;
  pagesSkipped: number;
  /** Pages skipped because they were open live, written meanwhile, or hold a saved live state not yet in their rows. */
  rerunLater: number;
  rows: number;
  converted: number;
  alreadyCanonical: number;
  moved: number;
  split: number;
  splitRowsAdded: number;
  plainTextMissing: number;
  plainTextFilled: number;
  paragraphEscapes: Record<string, number>;
  checkedFlags: Record<string, number>;
  checkedFlagRows: Array<{ pageId: string; blockId: string }>;
  renamed: Record<string, number>;
  inlineMarkers: Record<string, number>;
  blockMarkers: Record<string, number>;
  listSplits: Record<string, number>;
  documentSplits: Record<string, number>;
  /** Pages holding a paragraph row with a whole document, and those rows (T107, T078): ids only. */
  documentPages: Array<{ pageId: string; blockIds: string[] }>;
  keptBackslashes: Record<string, number>;
  byType: Record<string, TypeCounts>;
  failures: Array<{ pageId: string } & ConversionFailure>;
  skipped: Array<{ pageId: string; reason: ConversionSkip }>;
  errors: Array<{ pageId: string; error: string }>;
  durationMs: number;
};

const RERUN_LATER: ReadonlySet<ConversionSkip> = new Set(["live", "changed", "live_state"]);

function add(into: Record<string, number>, from: Record<string, number>): void {
  for (const [k, v] of Object.entries(from)) bump(into, k, v);
}

export async function runConversion(
  prisma: PrismaClient,
  redis: Redis | null,
  opts: {
    mode: "report" | "apply";
    pageId?: string;
    processId?: string;
    normalize?: ConvertOptions["normalize"];
    onStep?: ConvertOptions["onStep"];
    /** Called after each page (progress); receives no content. */
    onPage?: (result: PageConversionResult, done: number, total: number) => void;
  },
): Promise<ConversionSummary> {
  const started = Date.now();
  if (opts.mode === "apply" && !redis) throw new Error("--apply needs Redis: the live fence of each page is taken while it is converted");
  const processId = opts.processId ?? `convert-page-blocks:${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const pageIds = opts.pageId
    ? [opts.pageId]
    : (await prisma.page.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((p) => p.id);

  const summary: ConversionSummary = {
    mode: opts.mode,
    pages: pageIds.length,
    pagesConverted: 0,
    pagesUnchanged: 0,
    pagesWouldConvert: 0,
    pagesFilled: 0,
    pagesWouldFill: 0,
    pagesFailed: 0,
    pagesSkipped: 0,
    rerunLater: 0,
    rows: 0,
    converted: 0,
    alreadyCanonical: 0,
    moved: 0,
    split: 0,
    splitRowsAdded: 0,
    plainTextMissing: 0,
    plainTextFilled: 0,
    paragraphEscapes: {},
    checkedFlags: {},
    checkedFlagRows: [],
    renamed: {},
    inlineMarkers: {},
    blockMarkers: {},
    listSplits: {},
    documentSplits: {},
    documentPages: [],
    keptBackslashes: {},
    byType: {},
    failures: [],
    skipped: [],
    errors: [],
    durationMs: 0,
  };

  for (const [index, pageId] of pageIds.entries()) {
    const result = await convertPage(prisma, pageId, opts.mode, {
      ...(opts.normalize ? { normalize: opts.normalize } : {}),
      ...(opts.onStep ? { onStep: opts.onStep } : {}),
      ...(opts.mode === "apply" && redis ? { fence: { redis, processId } } : {}),
    });
    summary.rows += result.rows;
    summary.converted += result.converted;
    summary.alreadyCanonical += result.alreadyCanonical;
    summary.moved += result.moved;
    summary.split += result.split;
    summary.splitRowsAdded += result.splitRowsAdded;
    summary.plainTextMissing += result.plainTextMissing;
    summary.plainTextFilled += result.plainTextFilled;
    add(summary.paragraphEscapes, result.paragraphEscapes);
    add(summary.checkedFlags, result.checkedFlags);
    for (const blockId of result.checkedFlagRows) summary.checkedFlagRows.push({ pageId, blockId });
    add(summary.renamed, result.renamed);
    add(summary.inlineMarkers, result.inlineMarkers);
    add(summary.blockMarkers, result.blockMarkers);
    add(summary.listSplits, result.listSplits);
    add(summary.documentSplits, result.documentSplits);
    if (result.documentRows.length > 0) summary.documentPages.push({ pageId, blockIds: [...result.documentRows] });
    add(summary.keptBackslashes, result.keptBackslashes);
    for (const [type, counts] of Object.entries(result.byType)) {
      const into = (summary.byType[type] ??= { rows: 0, alreadyCanonical: 0, converted: 0, failures: 0 });
      into.rows += counts.rows;
      into.alreadyCanonical += counts.alreadyCanonical;
      into.converted += counts.converted;
      into.failures += counts.failures;
    }
    for (const f of result.failures) summary.failures.push({ pageId, ...f });
    switch (result.status) {
      case "converted":
        summary.pagesConverted += 1;
        break;
      case "unchanged":
        summary.pagesUnchanged += 1;
        break;
      case "would_convert":
        summary.pagesWouldConvert += 1;
        break;
      case "filled":
        summary.pagesFilled += 1;
        break;
      case "would_fill":
        summary.pagesWouldFill += 1;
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
          if (RERUN_LATER.has(result.skipped)) summary.rerunLater += 1;
        }
        break;
    }
    opts.onPage?.(result, index + 1, pageIds.length);
  }
  summary.durationMs = Date.now() - started;
  return summary;
}

/** 1 when any row failed a check or any page met an error; skipped pages (rerun later) do not fail the run. */
export function exitCodeOf(summary: ConversionSummary): number {
  return summary.failures.length > 0 || summary.errors.length > 0 ? 1 : 0;
}

/** The JSON summary, then a per-type table. Ids, types, counts and check names only. */
export function formatSummary(summary: ConversionSummary): string {
  const lines: string[] = [JSON.stringify(summary, null, 2), ""];
  // inline: gains formatting; blockmark: a line begins with a block marker; items: a list split into items;
  // docsplit: a paragraph document split into rows; backslash: a backslash kept as main shows it;
  // escapes: a paragraph escape hides a backslash, as main shows it; checked: a stored checked flag that reads unchecked.
  const header = ["type", "rows", "canonical", "converted", "inline", "blockmark", "items", "docsplit", "backslash", "escapes", "checked", "renamed", "failures"];
  const types = Object.keys(summary.byType).sort();
  const table = types.map((type) => {
    const c = summary.byType[type] as TypeCounts;
    const renamedInto = Object.entries(LEGACY_TYPE_RENAMES)
      .filter(([, to]) => to === type)
      .reduce((n, [from]) => n + (summary.renamed[from] ?? 0), 0);
    return [
      type,
      c.rows,
      c.alreadyCanonical,
      c.converted,
      summary.inlineMarkers[type] ?? 0,
      summary.blockMarkers[type] ?? 0,
      summary.listSplits[type] ?? 0,
      summary.documentSplits[type] ?? 0,
      summary.keptBackslashes[type] ?? 0,
      summary.paragraphEscapes[type] ?? 0,
      summary.checkedFlags[type] ?? 0,
      renamedInto,
      c.failures,
    ].map(String);
  });
  const widths = header.map((h, i) => Math.max(h.length, ...table.map((r) => (r[i] as string).length)));
  const fmt = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i] as number) : c.padStart(widths[i] as number))).join("  ");
  lines.push(fmt(header), ...table.map(fmt));
  lines.push(
    "",
    `pages ${summary.pages}: converted ${summary.pagesConverted}, unchanged ${summary.pagesUnchanged}, ` +
      `would convert ${summary.pagesWouldConvert}, filled ${summary.pagesFilled}, would fill ${summary.pagesWouldFill}, failed ${summary.pagesFailed}, skipped ${summary.pagesSkipped} ` +
      `(rerun later ${summary.rerunLater}), errors ${summary.errors.length}`,
    // T107: until converted, the new editor shows these rows as lines; T088 converts these pages first.
    `pages holding a paragraph row with a whole document: ${summary.documentPages.length}` +
      (summary.documentPages.length > 0 ? ` (${summary.documentPages.map((p) => p.pageId).join(", ")})` : ""),
  );
  return lines.join("\n") + "\n";
}

/**
 * Refuses an apply that a test configuration points at a database that is not
 * a test database (the database name must contain "test", the rule of the API
 * test setup). Null when the run may go on.
 */
export function refuseUnsafeTarget(env: { mode: "report" | "apply"; nodeEnv?: string; databaseUrl?: string }): string | null {
  if (env.mode !== "apply" || env.nodeEnv !== "test") return null;
  const name = (env.databaseUrl ?? "").split("/").pop()?.split("?")[0] ?? "";
  return name.toLowerCase().includes("test") ? null : "Refusing --apply: NODE_ENV is test and DATABASE_URL does not name a test database.";
}

// ─── Command line ────────────────────────────────────────────────────────────

export type ConversionArgs = { mode: "report" | "apply"; pageId?: string };

/** The command line, strictly: `--report` or `--apply`, and `--page <id>` or `--page=<id>`; anything else is refused (I2). */
export function parseConversionArgs(argv: string[]): ConversionArgs | string {
  let mode: ConversionArgs["mode"] | undefined;
  let pageId: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--report" || arg === "--apply") {
      const next = arg === "--apply" ? "apply" : "report";
      if (mode !== undefined) return "Pass exactly one of --report or --apply.";
      mode = next;
    } else if (arg === "--page" || arg.startsWith("--page=")) {
      if (pageId !== undefined) return "Pass --page once.";
      const id = arg === "--page" ? argv[++i] : arg.slice("--page=".length);
      if (!id || id.startsWith("-")) return "--page needs a page id.";
      pageId = id;
    } else {
      return "Unknown argument (nothing was read or written).";
    }
  }
  if (mode === undefined) return "Pass exactly one of --report or --apply.";
  return pageId === undefined ? { mode } : { mode, pageId };
}

/** Where the run goes, without credentials: the database host and name, the Redis host and database number (I6). */
export function describeTarget(databaseUrl: string, redisUrl: string | undefined): string {
  const where = (raw: string, kind: "db" | "redis"): string => {
    try {
      const u = new URL(raw);
      const host = `${u.hostname}${u.port ? `:${u.port}` : ""}`;
      const path = u.pathname.replace(/^\//, "");
      return kind === "db" ? `${host}/${path || "(default)"}` : `${host} db ${path === "" ? "0" : path}`;
    } catch {
      return "(unreadable URL)";
    }
  };
  return `database ${where(databaseUrl, "db")}; ${redisUrl ? `redis ${where(redisUrl, "redis")}` : "redis: not used"}`;
}

const USAGE = "Usage: npx tsx apps/api/src/scripts/convert-page-blocks.ts --report | --apply [--page <id>]";

async function main(): Promise<number> {
  const args = parseConversionArgs(process.argv.slice(2));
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
  // The fence is only a protection when this is the Redis the API uses, and no default may be used. A report
  // reads only and never connects to Redis, so it runs without one (T076 M1).
  if (!redisUrl && args.mode === "apply") {
    process.stderr.write("REDIS_URL is not set (the --apply fence needs it, and no default may be used).\n");
    return 2;
  }
  const refused = refuseUnsafeTarget({ mode: args.mode, nodeEnv: process.env["NODE_ENV"], databaseUrl });
  if (refused) {
    process.stderr.write(`${refused}\n`);
    return 2;
  }
  // A report never connects to Redis: its target line says so, whatever REDIS_URL holds.
  process.stderr.write(`[convert-page-blocks] ${args.mode}: ${describeTarget(databaseUrl, args.mode === "apply" ? redisUrl : undefined)}\n`);
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  // A command that does not answer fails within seconds instead of holding a page's row lock.
  const redis = args.mode === "apply" && redisUrl ? new Redis(redisUrl, { maxRetriesPerRequest: 1, commandTimeout: 2_000, connectTimeout: 5_000 }) : null;
  try {
    if (args.pageId && (await prisma.page.count({ where: { id: args.pageId } })) === 0) {
      process.stderr.write("No page has that id.\n");
      return 2;
    }
    const summary = await runConversion(prisma, redis, {
      mode: args.mode,
      ...(args.pageId ? { pageId: args.pageId } : {}),
      // One line per page, so an interrupted run leaves a record: ids and outcomes only.
      onPage: (result, done, total) => {
        const outcome = result.status === "skipped" ? `skipped:${result.skipped ?? ""}` : result.status;
        process.stderr.write(`[convert-page-blocks] ${done}/${total} ${result.pageId} ${outcome} rows=${result.rows} converted=${result.converted} failures=${result.failures.length}\n`);
      },
    });
    process.stdout.write(formatSummary(summary));
    return exitCodeOf(summary);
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
      process.stderr.write(`[convert-page-blocks] stopped: ${errorClass(error)}\n`);
      process.exit(1);
    },
  );
}
