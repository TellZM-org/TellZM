/**
 * The live document → `PageBlock` rows (spec 079, sections 7.1 and 7.6).
 *
 * Everything in the document is client-supplied. Before a pass converts it:
 *  - every top-level node gets an id this page may use: a missing or repeated
 *    id gets a new one (`repairTopLevelIds`), and so does an id that is not a
 *    row of this page AND either names a row of another page or is not of the
 *    shape our ids have (`BLOCK_ID_PATTERN`). The new ids are written into the
 *    document (one transaction, origin `PROJECTION_ORIGIN`), so the room sees
 *    them and the next pass does not make them again;
 *  - the document is read through the page schema (`yDocToDoc`, `docToBlocks`);
 *    any throw means "write nothing" and the caller resets the document.
 *
 * The rows are then written by `projectDocumentBlocks` in the block service,
 * the only module that writes `PageBlock`. This file reads rows (which ids
 * exist on which page) and writes nothing.
 */
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { publishPageUpdated } from "../../workflow/page-events.js";
import {
  OPAQUE_BLOCK_TYPE,
  Y_FRAGMENT,
  blocksToDoc,
  docToBlocks,
  fillerBudget,
  opaqueBlockNode,
  repairTopLevelIds,
  rowToNode,
  sharingFillers,
  topLevelBlockIds,
  yDocIsEmpty,
  yDocToDoc,
  type DocNode,
  type PageDocJSON,
} from "@axon/page-doc";
import type { OpaqueBlock, ProjectedBlock } from "../page-block.service.js";
import type { LiveRow } from "./page-rows.js";
import { recomputeBacklinks } from "../page-backlink.service.js";
import { recordSnapshot } from "../../entity-snapshot/entity-snapshot.service.js";

/**
 * The ids a block may get when it is not already a row of this page:
 *  - `c` + 24 lowercase letters/digits: what Prisma's `cuid()` makes for `PageBlock.id`;
 *  - `b_` + 24 lowercase hex digits: what the browser editor (`newBlockId`) and
 *    `newServerBlockId` make.
 * Anything else (another length, other characters, a 10 KB string) is replaced.
 * An id that IS a row of this page is kept whatever its shape: ids of existing
 * rows never change.
 */
export const BLOCK_ID_PATTERN = /^(?:c[a-z0-9]{24}|b_[0-9a-f]{24})$/;

/** Ids longer than this are never looked up: no stored id is that long, and they are replaced. */
export const MAX_LOOKUP_ID_LENGTH = 64;

/** The origin of the projection's own id repairs (they do not schedule another projection). */
export const PROJECTION_ORIGIN = "page-live:projection";

export function newServerBlockId(): string {
  return `b_${randomBytes(12).toString("hex")}`;
}

/** Which of the given ids are rows of `pageId`, and which are rows of other pages. */
export async function lookUpBlockIds(
  prisma: PrismaClient,
  pageId: string,
  ids: string[],
): Promise<{ own: Set<string>; foreign: Set<string> }> {
  const own = new Set<string>();
  const foreign = new Set<string>();
  const candidates = [...new Set(ids.filter((id) => id.length <= MAX_LOOKUP_ID_LENGTH))];
  if (candidates.length === 0) return { own, foreign };
  const rows = await prisma.pageBlock.findMany({ where: { id: { in: candidates } }, select: { id: true, pageId: true } });
  for (const row of rows) (row.pageId === pageId ? own : foreign).add(row.id);
  return { own, foreign };
}

/** The non-null top-level ids of a document. */
export function documentIds(ydoc: Y.Doc): string[] {
  return topLevelBlockIds(ydoc).filter((id): id is string => id !== null);
}

export type OpaqueRow = NonNullable<OpaqueBlock["opaque"]>;

/**
 * A page's rows as one document, one top-level node per row. A row that cannot
 * become a node (`rowToNode` of the package, the one rule the browser uses
 * too) is carried as an opaque island: the document holds only its id, the
 * server keeps the row as it was read, and a projection never rewrites it (see
 * `OpaqueBlock`). `onOpaque` is told the ids.
 */
export function rowsToDocument(rows: LiveRow[], onOpaque: (ids: string[]) => void): { doc: PageDocJSON; opaque: Map<string, OpaqueRow> } {
  const opaque = new Map<string, OpaqueRow>();
  // One read of one page: one budget of filler cells, its own (the browser builds the same document the same way).
  const nodes = sharingFillers(fillerBudget(), () =>
    rows.map((row): DocNode => {
      const node = rowToNode(row);
      if (node) return node;
      opaque.set(row.id, {
        type: row.type,
        content: row.content ?? null,
        props: row.props ?? null,
        direction: typeof row.direction === "string" ? row.direction : "auto",
        plainText: row.plainText,
      });
      return opaqueBlockNode(row.id, row.direction);
    }),
  );
  if (opaque.size > 0) onOpaque([...opaque.keys()]);
  // No rows is the empty page's placeholder, as `blocksToDoc` makes it.
  return { doc: nodes.length === 0 ? blocksToDoc([]) : { type: "doc", content: nodes }, opaque };
}

/**
 * The id a top-level node is projected as opaque under, or null: any node
 * carrying the id of a row kept opaque (whatever an editor changed about the
 * node, the row is the server's copy), and any opaque island (one the server
 * did not make is then left out).
 */
function opaqueIdOf(node: DocNode, opaque: ReadonlyMap<string, OpaqueRow>): string | null {
  const id = node.attrs?.["blockId"];
  if (typeof id === "string" && opaque.has(id)) return id;
  if (node.type !== "island" || node.attrs?.["blockType"] !== OPAQUE_BLOCK_TYPE) return null;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * Makes every top-level id one this page may store (see the file comment) and
 * reads the document as blocks. Synchronous, so no update can arrive between
 * the repair and the read. `null` when the document has no nodes at all (not
 * seeded: nothing to write). Throws when the document cannot be read or an id
 * cannot be made; the caller writes nothing.
 *
 * `known.own` holds the ids that are rows of this page now or were at any time
 * in this session (so delete-then-undo keeps an id of any shape); an id that is
 * a row of another page is never kept. An opaque island the server did not
 * make (`opaque` does not have its id) is left out of the blocks; `onForged`
 * is told its id.
 */
/**
 * True when a saved document carries an opaque island the server no longer
 * keeps a row opaque for (an older process could not read that row; this one
 * can): the state is stale, and the document is built from the rows instead.
 */
export function hasStaleOpaque(ydoc: Y.Doc, opaque: ReadonlyMap<string, OpaqueRow>): boolean {
  return ydoc
    .getXmlFragment(Y_FRAGMENT)
    .toArray()
    .some((node) => {
      if (!(node instanceof Y.XmlElement) || node.nodeName !== "island" || node.getAttribute("blockType") !== OPAQUE_BLOCK_TYPE) return false;
      const id: unknown = node.getAttribute("blockId");
      return typeof id !== "string" || !opaque.has(id);
    });
}

export function prepareDocument(
  ydoc: Y.Doc,
  known: { own: Set<string>; foreign: Set<string> },
  newId: () => string,
  opaque: ReadonlyMap<string, OpaqueRow> = new Map(),
  onForged: (id: string) => void = () => undefined,
): ProjectedBlock[] | null {
  if (yDocIsEmpty(ydoc)) return null;

  repairTopLevelIds(ydoc, newId, PROJECTION_ORIGIN);

  const usable = (id: string): boolean => !known.foreign.has(id) && (known.own.has(id) || BLOCK_ID_PATTERN.test(id));
  const elements = ydoc
    .getXmlFragment(Y_FRAGMENT)
    .toArray()
    .filter((node): node is Y.XmlElement => node instanceof Y.XmlElement);
  const present = new Set(documentIds(ydoc));
  const replacements: Array<{ element: Y.XmlElement; id: string }> = [];
  for (const element of elements) {
    const id: unknown = element.getAttribute("blockId");
    if (typeof id !== "string" || id === "" || usable(id)) continue;
    let fresh = "";
    for (let attempt = 0; attempt < 100 && (fresh === "" || present.has(fresh) || !usable(fresh)); attempt++) fresh = newId();
    if (fresh === "" || present.has(fresh) || !usable(fresh)) throw new Error("no usable block id could be made");
    present.add(fresh);
    replacements.push({ element, id: fresh });
  }
  if (replacements.length > 0) {
    ydoc.transact(() => {
      for (const { element, id } of replacements) element.setAttribute("blockId", id);
    }, PROJECTION_ORIGIN);
  }

  // An opaque island is read as a stand-in paragraph with its id, then swapped for the server's copy.
  const doc = yDocToDoc(ydoc);
  const standIns = new Map<number, string>();
  const content = (doc.content ?? []).map((node, index) => {
    const id = opaqueIdOf(node, opaque);
    if (id === null) return node;
    standIns.set(index, id);
    return { type: "paragraph", attrs: { blockId: id, dir: "auto" } };
  });
  const blocks = docToBlocks({ ...doc, content });
  const out: ProjectedBlock[] = [];
  blocks.forEach((block, index) => {
    const id = standIns.get(index);
    if (id === undefined) {
      out.push(block);
      return;
    }
    const row = opaque.get(id);
    if (row) out.push({ id, opaque: row });
    // A row of this page (now or this session) the server has no copy of: kept exactly as stored, never deleted.
    else if (known.own.has(id) && !known.foreign.has(id)) out.push({ id, opaque: null });
    else onForged(id);
  });
  return out;
}

export type AfterProjectionDeps = {
  prisma: PrismaClient;
  /** Tells the people who can open the page that it changed. */
  pageUpdated?: (page: { pageId: string; workspaceId: string }) => Promise<void> | void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  /** The debounce of page.updated (spec 080, T116). Without it no page.updated is published. */
  redis?: Redis;
};

/**
 * What every block write does after it commits, for a committed projection:
 * backlinks recomputed, a version snapshot recorded (attributed as block writes
 * attribute it), `page:updated` told to the workspace room. Each step is
 * independent; a failure is logged and never undoes the rows.
 */
export async function afterProjection(
  deps: AfterProjectionDeps,
  page: { pageId: string; workspaceId: string },
  actorId: string | null,
): Promise<void> {
  try {
    await recomputeBacklinks(deps.prisma, page.pageId);
  } catch (err) {
    deps.warn({ pageId: page.pageId, errorClass: errorClass(err) }, "after projection: backlinks failed");
  }
  try {
    await recordSnapshot(deps.prisma, { entityType: "PAGE", entityId: page.pageId, source: "USER", authorId: actorId });
  } catch (err) {
    deps.warn({ pageId: page.pageId, errorClass: errorClass(err) }, "after projection: snapshot failed");
  }
  try {
    await deps.pageUpdated?.(page);
  } catch (err) {
    deps.warn({ pageId: page.pageId, errorClass: errorClass(err) }, "after projection: page:updated failed");
  }
  try {
    await publishPageUpdated(deps.prisma, deps.redis, page, actorId);
  } catch (err) {
    deps.warn({ pageId: page.pageId, errorClass: errorClass(err) }, "after projection: page.updated failed");
  }
}

/** The class of an error, for logs that must not carry document content. */
export function errorClass(err: unknown): string {
  if (err instanceof Error) return err.constructor.name || err.name;
  return typeof err;
}
