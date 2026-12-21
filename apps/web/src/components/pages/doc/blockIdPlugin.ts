import { Extension } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "y-prosemirror";
import { OPAQUE_BLOCK_TYPE, docToBlocks, isIslandBlockType } from "@axon/page-doc";
import type { DocNode } from "@axon/page-doc";
import { newBlockId } from "./extensions";
import { isFromYjs } from "./remoteOrigin";

/**
 * Block ids in the browser editor (research.md R-D1).
 *
 * One top-level node is one block row, and its `blockId` is the row's id. The
 * rule is the package's `repairTopLevelIds` (the server's repair of the live
 * document), applied by `appendTransaction` in the same transaction as the
 * edit: outside the exact empty-page placeholder every top-level node without
 * an id gets a new one, and of an id two nodes share the first in document
 * order keeps it and each later one gets a new one. Enter keeps the id on the
 * first half (the schema does not keep `blockId` on split); Backspace joins
 * into the previous block, which keeps its id.
 *
 * Blocks that come in from outside the document never bring an id:
 * - a paste: `transformPasted` removes the ids of the pasted top-level nodes,
 *   so they get new ones even when the id is unused here (a block copied from
 *   another page names a row of that page, which the save refuses). A paste
 *   always arrives as clipboard HTML, so a cut and paste inside this editor
 *   cannot be told from a paste of another page's copy: it gets a new id too.
 * - a drop of anything that is not this editor's own drag: the same.
 * A pasted or dropped island that no writer accepts is removed, at any depth:
 * one whose type fails the package's island-type test (`<div data-island>`
 * without a type) and the opaque placeholder of a row the document cannot
 * hold (a copy of it would be a second placeholder no row stands behind).
 * Either would make the whole page unsavable. A column or toggle body left
 * empty by that gets one empty paragraph; a paste left with nothing at all
 * changes nothing (the selection is not deleted).
 * A drag inside the editor keeps its ids, and always moves (`dragCopies` is
 * off): a copy by drag would put a second node beside the original under the
 * same id.
 *
 * A transaction that carries y-prosemirror's sync-plugin meta for a change
 * from Yjs (a remote update, or the binding's own render) is not rewritten:
 * the server repairs the live document by the same rule. For the same reason
 * nothing is repaired when the editor is created over a live document.
 */

export type BlockIdPluginOptions = { newId: () => string };

/** Whether a pasted island can be stored: a known island type, and not the opaque placeholder. */
function isWritableIsland(node: PMNode): boolean {
  const blockType: unknown = node.attrs.blockType;
  return isIslandBlockType(blockType) && blockType !== OPAQUE_BLOCK_TYPE;
}

/**
 * The fragment without unwritable islands, at any depth. A node whose content
 * lost a child is rebuilt with `createAndFill`, which adds what its content
 * rule requires; a node that cannot be rebuilt is dropped too. A node that
 * lost every child and may hold a paragraph (a column, a toggle body: their
 * rule allows them to be empty) gets one empty paragraph, so the paste never
 * leaves a column or toggle with nowhere to type. `null` when nothing was
 * removed.
 */
function withoutUnwritableIslandsIn(fragment: Fragment): Fragment | null {
  let changed = false;
  const kept: PMNode[] = [];
  fragment.forEach((node) => {
    if (node.type.name === "island") {
      if (isWritableIsland(node)) kept.push(node);
      else changed = true;
      return;
    }
    const content = node.isLeaf ? null : withoutUnwritableIslandsIn(node.content);
    if (content === null) {
      kept.push(node);
      return;
    }
    changed = true;
    const rebuilt = node.type.createAndFill(node.attrs, content.childCount === 0 ? emptyBody(node) : content, node.marks);
    if (rebuilt !== null) kept.push(rebuilt);
  });
  return changed ? Fragment.fromArray(kept) : null;
}

/** One empty paragraph when the node may hold one, else nothing (`createAndFill` then adds what its rule requires). */
function emptyBody(node: PMNode): Fragment {
  const paragraph = node.type.schema.nodes.paragraph;
  if (paragraph === undefined) return Fragment.empty;
  const after = node.type.contentMatch.matchType(paragraph);
  return after !== null && after.validEnd ? Fragment.from(paragraph.create()) : Fragment.empty;
}

/** How deep the first (or last) child chain of a fragment goes: the most a slice of it can be open on that side. */
function openDepth(fragment: Fragment, side: "start" | "end"): number {
  let depth = 0;
  let node = side === "start" ? fragment.firstChild : fragment.lastChild;
  while (node !== null && !node.isLeaf && !node.isTextblock) {
    depth += 1;
    node = side === "start" ? node.firstChild : node.lastChild;
  }
  return node !== null && node.isTextblock ? depth + 1 : depth;
}

/**
 * The slices a paste was left with after every block in it was removed. Each
 * is its own empty slice (not the shared `Slice.empty`), so `handlePaste` can
 * tell it from any other and stop the paste: replacing the selection with
 * nothing would delete the selected text.
 */
const emptiedPastes = new WeakSet<Slice>();

function withoutUnwritableIslands(slice: Slice): Slice {
  const content = withoutUnwritableIslandsIn(slice.content);
  if (content === null) return slice;
  if (content.size === 0) {
    const emptied = new Slice(Fragment.empty, 0, 0);
    emptiedPastes.add(emptied);
    return emptied;
  }
  return new Slice(content, Math.min(slice.openStart, openDepth(content, "start")), Math.min(slice.openEnd, openDepth(content, "end")));
}

export const blockIdPluginKey = new PluginKey("pageDocBlockIds");

export { isFromYjs };

function idOf(node: PMNode): string | null {
  const id: unknown = node.attrs.blockId;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * The exact empty-page placeholder: one empty node with no id that the package's
 * `docToBlocks` reads as "no rows". The package decides (its own predicate,
 * through `docToBlocks`), so the browser and the server agree on it.
 */
function isPlaceholder(doc: PMNode): boolean {
  if (doc.childCount !== 1) return false;
  const only = doc.child(0);
  if (only.childCount !== 0 || idOf(only) !== null) return false;
  const json: DocNode = only.toJSON();
  try {
    return docToBlocks({ type: "doc", content: [json] }).length === 0;
  } catch {
    return false;
  }
}

/** The ids `repairTopLevelIds` would write, as positions of top-level nodes; `newId` is called in document order. */
function blockIdRepairs(doc: PMNode, newId: () => string): { pos: number; id: string }[] {
  if (doc.childCount === 0 || isPlaceholder(doc)) return [];
  const present = new Set<string>();
  doc.forEach((node) => {
    const id = idOf(node);
    if (id !== null) present.add(id);
  });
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

  const writes: { pos: number; id: string }[] = [];
  const kept = new Set<string>();
  doc.forEach((node, pos) => {
    const id = idOf(node);
    if (id === null || kept.has(id)) writes.push({ pos, id: fresh() });
    else kept.add(id);
  });
  return writes;
}

function repairTransaction(state: EditorState, newId: () => string): Transaction | null {
  const writes = blockIdRepairs(state.doc, newId);
  if (writes.length === 0) return null;
  const tr = state.tr;
  for (const { pos, id } of writes) tr.setNodeAttribute(pos, "blockId", id);
  return tr;
}

/** The slice without the ids of its top-level nodes. */
function withoutBlockIds(slice: Slice): Slice {
  let changed = false;
  const nodes: PMNode[] = [];
  slice.content.forEach((node) => {
    if (node.attrs.blockId !== undefined && node.attrs.blockId !== null) {
      changed = true;
      nodes.push(node.type.create({ ...node.attrs, blockId: null }, node.content, node.marks));
    } else {
      nodes.push(node);
    }
  });
  return changed ? new Slice(Fragment.fromArray(nodes), slice.openStart, slice.openEnd) : slice;
}

export const blockIdPlugin = Extension.create<BlockIdPluginOptions>({
  name: "pageDocBlockIds",

  addOptions() {
    return { newId: newBlockId };
  },

  addProseMirrorPlugins() {
    const { newId } = this.options;
    return [
      new Plugin({
        key: blockIdPluginKey,
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          if (transactions.some(isFromYjs)) return null;
          return repairTransaction(newState, newId);
        },
        props: {
          transformPasted(slice, view) {
            // This editor's own drag keeps its ids: the drop moves the nodes.
            if (view.dragging !== null && view.dragging.slice === slice) return slice;
            return withoutBlockIds(withoutUnwritableIslands(slice));
          },
          // A paste with nothing usable left changes nothing. (A drop of such a
          // slice already inserts nothing, and deletes only on this editor's own
          // drag, which is never filtered.)
          handlePaste: (_view, _event, slice) => emptiedPastes.has(slice),
          dragCopies: () => false,
        },
      }),
    ];
  },

  onCreate() {
    // Over a live document the content comes from Yjs; the server repairs it.
    if (ySyncPluginKey.getState(this.editor.state) !== undefined) return;
    const tr = repairTransaction(this.editor.state, this.options.newId);
    // Not an undo step: undo must not take the ids away again.
    if (tr !== null) this.editor.view.dispatch(tr.setMeta("addToHistory", false));
  },
});
