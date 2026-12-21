import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "y-prosemirror";
import * as Y from "yjs";
import { blockToNode, blocksToDoc, isEmptyPagePlaceholder } from "./convert.js";
import { pageDocSchema } from "./schema.js";
import type { CanonicalBlock, DocNode, PageDocJSON } from "./types.js";

/**
 * The page document as a Yjs document, and the writes the server makes to it.
 *
 * The browser editor binds to the same Y.Doc through Tiptap's Collaboration
 * extension, whose fragment is named `"default"`. What `docToYDoc` writes is what
 * that binding writes (the binding's own helpers, with `pageDocSchema`), so an
 * editor opening the document sees exactly the page.
 *
 * Two facts about the binding shape this file:
 * - It does not store attributes whose value is `null`. `yDocToDoc` therefore
 *   returns the document through the schema again, which fills them back in.
 * - Yjs has no "move" for XML children. `move` is a delete plus an insert of a
 *   copy; typing that reaches the old element after the move is lost with it.
 */

/** The name of the Y.XmlFragment that holds the page; Tiptap's Collaboration extension's default. */
export const Y_FRAGMENT = "default";

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ─── Document ⇄ Y.Doc ────────────────────────────────────────────────────────

/** A new Y.Doc holding `doc`, written the way the editor binding writes it. */
export function docToYDoc(doc: PageDocJSON): Y.Doc {
  const ydoc = new Y.Doc();
  prosemirrorJSONToYXmlFragment(pageDocSchema, doc, ydoc.getXmlFragment(Y_FRAGMENT));
  return ydoc;
}

/**
 * The document in a Y.Doc, in the schema's full form (every attribute present).
 *
 * A fragment with no nodes at all (a document nobody has written yet, see
 * `yDocIsEmpty`) is `{ type: "doc", content: [] }`. A fragment the schema cannot
 * read throws; callers writing rows treat any throw as "write nothing".
 */
export function yDocToDoc(ydoc: Y.Doc): PageDocJSON {
  const fragment = ydoc.getXmlFragment(Y_FRAGMENT);
  if (fragment.length === 0) return { type: "doc", content: [] };
  return pageDocSchema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(fragment)).toJSON() as PageDocJSON;
}

/** True when the fragment has no nodes at all: the document has not been seeded yet. */
export function yDocIsEmpty(ydoc: Y.Doc): boolean {
  return ydoc.getXmlFragment(Y_FRAGMENT).length === 0;
}

// ─── Reading the top level ───────────────────────────────────────────────────

function blockIdOf(node: unknown): string | null {
  if (!(node instanceof Y.XmlElement)) return null;
  const id: unknown = node.getAttribute("blockId");
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * The `blockId` of every top-level node, in order; `null` for a node without one
 * (the empty-page placeholder). Reads the elements' attributes and converts nothing,
 * so it is cheap enough to call on every update.
 */
export function topLevelBlockIds(ydoc: Y.Doc): (string | null)[] {
  return ydoc
    .getXmlFragment(Y_FRAGMENT)
    .toArray()
    .map((node) => blockIdOf(node));
}

/** The position of a block among the top-level nodes; -1 when it is not there. */
export function findTopLevelIndex(ydoc: Y.Doc, blockId: string): number {
  if (blockId === "") return -1;
  return topLevelBlockIds(ydoc).indexOf(blockId);
}

/** The empty-page placeholder: exactly one node, and `docToBlocks` reads it as "no rows" (its own predicate decides). */
function isPlaceholder(fragment: Y.XmlFragment): boolean {
  if (fragment.length !== 1) return false;
  const only = fragment.get(0);
  if (!(only instanceof Y.XmlElement) || only.length !== 0) return false;
  return isEmptyPagePlaceholder({ type: only.nodeName, attrs: only.getAttributes() });
}

// ─── Building elements ───────────────────────────────────────────────────────

/**
 * Detached Y.XmlElements for document nodes, made by the binding's own writer in a scratch
 * document and copied out (a Yjs type cannot be moved between documents). Throws when a node
 * is not valid for the page schema, before anything has touched the live document.
 */
function elementsForNodes(nodes: DocNode[]): Y.XmlElement[] {
  const doc: PageDocJSON = { type: "doc", content: nodes };
  pageDocSchema.nodeFromJSON(doc).check();
  const scratch = new Y.Doc();
  const fragment = scratch.getXmlFragment(Y_FRAGMENT);
  prosemirrorJSONToYXmlFragment(pageDocSchema, doc, fragment);
  return fragment.toArray().map((node) => {
    if (!(node instanceof Y.XmlElement)) throw new Error("a top-level block must be an element");
    return node.clone();
  });
}

function elementsForBlocks(blocks: CanonicalBlock[]): Y.XmlElement[] {
  for (const block of blocks) {
    if (!isRec(block) || typeof block.id !== "string" || block.id === "") throw new Error("a block needs an id");
  }
  return elementsForNodes(blocks.map(blockToNode));
}

function placeholderElement(): Y.XmlElement {
  const [element] = elementsForNodes(blocksToDoc([]).content);
  if (element === undefined) throw new Error("no placeholder");
  return element;
}

// ─── Server operations ───────────────────────────────────────────────────────

/**
 * A write from a source that is not the editor. `insert` and `move` take positions in the list
 * of blocks and clamp them into it; `move`'s `toIndex` is the position the block has afterwards.
 */
export type ServerOp =
  | { op: "insert"; index: number; block: CanonicalBlock }
  | { op: "replace"; blockId: string; block: CanonicalBlock }
  | { op: "delete"; blockId: string }
  | { op: "move"; blockId: string; toIndex: number }
  | { op: "replaceAll"; blocks: CanonicalBlock[] };

export type ServerOpResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "duplicate_id" | "invalid" };

const OK: ServerOpResult = { ok: true };
const INVALID: ServerOpResult = { ok: false, reason: "invalid" };
const NOT_FOUND: ServerOpResult = { ok: false, reason: "not_found" };
const DUPLICATE: ServerOpResult = { ok: false, reason: "duplicate_id" };

function clampIndex(index: number, length: number): number {
  return Math.min(Math.max(Math.trunc(index), 0), length);
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && !Number.isNaN(value);
}

/**
 * Applies one write to the live document, in one transaction carrying `origin`.
 *
 * Each operation touches only the top-level element(s) it concerns; the other elements stay the
 * same Y objects, so concurrent typing in them is untouched and the update stays small. Only
 * `replaceAll` rebuilds the whole fragment.
 *
 * Validation and conversion happen first, before the transaction opens; a failure there changes
 * nothing, emits no update and is the result `{ ok: false }`. Once the transaction is entered the
 * result is `{ ok: true }`: Yjs runs the `update` listeners and observers inside `transact`, and an
 * exception one of them throws propagates out of this function unchanged (the change is already in
 * the document; it is the listener's bug, not a rejected op).
 *
 * - `replace` deletes the element and puts a new one in its place, so what someone typed into the
 *   old element at the same moment is lost with it.
 * - `move` is the same with a copy of the element; the same holds.
 * - An empty page is one placeholder paragraph with no id: `insert` replaces it, and `delete` of
 *   the last block or `replaceAll` with `[]` leaves it.
 *
 * Call it outside any transaction: inside an open transaction on the same document Yjs joins it and
 * the outer origin applies, not `origin`.
 *
 * Single writer per document: concurrent server operations on two copies of a document (two
 * `move`s or `replace`s of one block, a `delete` of the last block against an `insert`) can leave
 * a block id twice or a node without an id. `repairTopLevelIds` puts that right.
 */
export function applyServerOp(ydoc: Y.Doc, op: ServerOp, origin: unknown): ServerOpResult {
  let plan: Plan;
  try {
    plan = prepare(ydoc, op);
  } catch {
    return INVALID;
  }
  if ("result" in plan) return plan.result;
  ydoc.transact(plan.apply, origin);
  return OK;
}

/** Either the answer without touching the document, or the mutation to run inside the transaction. */
type Plan = { result: ServerOpResult } | { apply: () => void };

function prepare(ydoc: Y.Doc, op: ServerOp): Plan {
  if (!isRec(op)) return { result: INVALID };
  const fragment = ydoc.getXmlFragment(Y_FRAGMENT);

  switch (op.op) {
    case "insert": {
      if (!isIndex(op.index) || !isRec(op.block)) return { result: INVALID };
      const [element] = elementsForBlocks([op.block]);
      if (element === undefined) return { result: INVALID };
      if (topLevelBlockIds(ydoc).includes(op.block.id)) return { result: DUPLICATE };
      const placeholder = isPlaceholder(fragment);
      const at = clampIndex(op.index, fragment.length);
      return {
        apply: () => {
          if (placeholder) fragment.delete(0, 1);
          fragment.insert(placeholder ? 0 : at, [element]);
        },
      };
    }

    case "replace": {
      if (typeof op.blockId !== "string" || !isRec(op.block)) return { result: INVALID };
      if (op.block.id !== op.blockId) return { result: INVALID };
      const at = findTopLevelIndex(ydoc, op.blockId);
      if (at < 0) return { result: NOT_FOUND };
      const [element] = elementsForBlocks([op.block]);
      if (element === undefined) return { result: INVALID };
      return {
        apply: () => {
          fragment.delete(at, 1);
          fragment.insert(at, [element]);
        },
      };
    }

    case "delete": {
      if (typeof op.blockId !== "string") return { result: INVALID };
      const at = findTopLevelIndex(ydoc, op.blockId);
      if (at < 0) return { result: NOT_FOUND };
      const placeholder = fragment.length === 1 ? placeholderElement() : null;
      return {
        apply: () => {
          fragment.delete(at, 1);
          if (placeholder !== null) fragment.insert(0, [placeholder]);
        },
      };
    }

    case "move": {
      if (typeof op.blockId !== "string" || !isIndex(op.toIndex)) return { result: INVALID };
      const from = findTopLevelIndex(ydoc, op.blockId);
      if (from < 0) return { result: NOT_FOUND };
      const to = clampIndex(op.toIndex, fragment.length - 1);
      if (to === from) return { result: OK };
      const source = fragment.get(from);
      if (!(source instanceof Y.XmlElement)) return { result: INVALID };
      const copy = source.clone();
      return {
        apply: () => {
          fragment.delete(from, 1);
          fragment.insert(to, [copy]);
        },
      };
    }

    case "replaceAll": {
      if (!Array.isArray(op.blocks)) return { result: INVALID };
      const elements = op.blocks.length === 0 ? [placeholderElement()] : elementsForBlocks(op.blocks);
      const seen = new Set<string>();
      for (const block of op.blocks) {
        if (seen.has(block.id)) return { result: DUPLICATE };
        seen.add(block.id);
      }
      if (op.blocks.length === 0 && isPlaceholder(fragment)) return { result: OK };
      return {
        apply: () => {
          if (fragment.length > 0) fragment.delete(0, fragment.length);
          fragment.insert(0, elements);
        },
      };
    }

    default:
      return { result: INVALID };
  }
}

// ─── Repair ──────────────────────────────────────────────────────────────────

/**
 * Puts right what concurrency can leave in the top level: a node without a `blockId` next to real
 * blocks (a delete of the last block against an insert; an insert beside a placeholder someone has
 * typed into), or one `blockId` on two nodes (two concurrent moves of a block). Either makes
 * `docToBlocks` throw for the page.
 *
 * A document with no nodes, or exactly the empty-page placeholder, is left alone. Otherwise, in one
 * transaction carrying `origin`: every top-level element without an id gets `newId()` (an empty
 * paragraph included: it becomes an ordinary empty block, nothing is deleted), and of every id that
 * occurs more than once the first occurrence keeps it and each later one gets `newId()`. Nothing to
 * do means no transaction and no update.
 *
 * Only the `blockId` attribute of those elements is written: no copy, no delete, so text someone
 * is typing into them is untouched. If two documents repair at once the attribute is last-writer-wins
 * and they converge on one id per node. `newId` is called before the transaction opens; an id it
 * returns that is already on the page is asked for again.
 */
export function repairTopLevelIds(ydoc: Y.Doc, newId: () => string, origin: unknown): { assigned: number; deduped: number } {
  const fragment = ydoc.getXmlFragment(Y_FRAGMENT);
  if (fragment.length === 0 || isPlaceholder(fragment)) return { assigned: 0, deduped: 0 };

  const nodes = fragment.toArray();
  const present = new Set<string>();
  for (const node of nodes) {
    const id = blockIdOf(node);
    if (id !== null) present.add(id);
  }
  const fresh = (): string => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = newId();
      if (typeof id === "string" && id !== "" && !present.has(id)) {
        present.add(id);
        return id;
      }
    }
    throw new Error("newId did not produce an unused block id");
  };

  const writes: { element: Y.XmlElement; id: string }[] = [];
  let assigned = 0;
  let deduped = 0;
  const kept = new Set<string>();
  for (const node of nodes) {
    if (!(node instanceof Y.XmlElement)) continue;
    const id = blockIdOf(node);
    if (id === null) {
      writes.push({ element: node, id: fresh() });
      assigned++;
    } else if (kept.has(id)) {
      writes.push({ element: node, id: fresh() });
      deduped++;
    } else {
      kept.add(id);
    }
  }
  if (writes.length === 0) return { assigned: 0, deduped: 0 };

  ydoc.transact(() => {
    for (const { element, id } of writes) element.setAttribute("blockId", id);
  }, origin);
  return { assigned, deduped };
}
