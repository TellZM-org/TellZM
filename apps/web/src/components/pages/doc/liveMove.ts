/**
 * Moving content on a live page (spec 079, Phase 7 fix round 1, C1, step 1).
 *
 * A move written as a ProseMirror change reaches the shared document through
 * y-prosemirror's diff, which rewrites the shifted elements in place: the
 * element of one block is given another block's content, and what another
 * person was typing into it at that moment lands in the wrong block. So in
 * live mode a move never goes through ProseMirror: it is applied to the
 * shared document as a delete and an insert of a clone of exactly the moved
 * elements, and nothing else is touched. One Yjs transaction, with the
 * binding's origin, so that this person's undo manager takes it as one step.
 *
 * Used for a table's rows and columns moved or sorted: they carry no id, so
 * the guard of the binding's write path (`liveWriteGuard.ts`, fix round 2,
 * N1), which lines up the top-level blocks by id, cannot line them up. A
 * top-level block moved by its handle, by Mod-Shift-Arrow or by the block menu
 * is an ordinary change since that guard.
 */
import * as Y from "yjs";
import { ySyncPluginKey, yUndoPluginKey } from "y-prosemirror";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/**
 * A new order of the children of one node. `path`: child indices from the
 * document to that node ([] = the page itself). `order[i]`: the index (before)
 * of the child that ends at place `i`. `moved`: the indices (before) of the
 * children that move; the others keep their order. When absent, the fewest
 * children that make the order are moved.
 */
export type Reorder = { path: number[]; order: number[]; moved?: number[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

type Binding = { doc: Y.Doc; type: Y.XmlFragment };

function bindingOf(state: EditorState): Binding | null {
  const value: unknown = ySyncPluginKey.getState(state);
  if (!isRecord(value)) return null;
  const binding = value.binding;
  if (!isRecord(binding)) return null;
  const { doc, type } = binding;
  return doc instanceof Y.Doc && type instanceof Y.XmlFragment ? { doc, type } : null;
}

/** Whether this editor is bound to a live document. */
export function isLive(state: EditorState): boolean {
  return bindingOf(state) !== null;
}

/** Child indices from the document to the node that starts at `pos`. */
export function pathTo(doc: PMNode, pos: number): number[] {
  const $pos = doc.resolve(pos);
  const path: number[] = [];
  for (let depth = 0; depth <= $pos.depth; depth++) path.push($pos.index(depth));
  return path;
}

/** The longest run of indices that keeps its order: what need not move. */
export function keptOf(order: number[]): Set<number> {
  const tails: number[] = [];
  const tailAt: number[] = [];
  const previous: number[] = new Array<number>(order.length).fill(-1);
  for (let i = 0; i < order.length; i++) {
    const value = order[i]!;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid]! < value) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = value;
    tailAt[lo] = i;
    previous[i] = lo > 0 ? tailAt[lo - 1]! : -1;
  }
  const kept = new Set<number>();
  let at = tails.length > 0 ? tailAt[tails.length - 1]! : -1;
  while (at >= 0) {
    kept.add(order[at]!);
    at = previous[at]!;
  }
  return kept;
}

function isPermutation(order: number[]): boolean {
  const seen = new Set(order);
  return seen.size === order.length && order.every((index) => Number.isInteger(index) && index >= 0 && index < order.length);
}

/** The children that move: as given when the others keep their order, else the fewest. */
function movedOf(reorder: Reorder): Set<number> {
  if (reorder.moved !== undefined) {
    const moved = new Set(reorder.moved);
    const others = reorder.order.filter((index) => !moved.has(index));
    if (others.every((index, i) => i === 0 || others[i - 1]! < index)) return moved;
  }
  const kept = keptOf(reorder.order);
  return new Set(reorder.order.filter((index) => !kept.has(index)));
}

/** The shared element at `path`, checked against the editor's node there; null when they do not match. */
function elementAt(binding: Binding, doc: PMNode, path: number[]): { parent: Y.XmlFragment | Y.XmlElement; node: PMNode } | null {
  let parent: Y.XmlFragment | Y.XmlElement = binding.type;
  let node = doc;
  for (const index of path) {
    if (index < 0 || index >= node.childCount || index >= parent.length) return null;
    const child: unknown = parent.get(index);
    const pmChild = node.child(index);
    if (!(child instanceof Y.XmlElement) || child.nodeName !== pmChild.type.name) return null;
    parent = child;
    node = pmChild;
  }
  if (parent.length !== node.childCount) return null;
  for (let i = 0; i < node.childCount; i++) {
    const child: unknown = parent.get(i);
    if (!(child instanceof Y.XmlElement) || child.nodeName !== node.child(i).type.name) return null;
  }
  return { parent, node };
}

function undoManagerOf(state: EditorState): Y.UndoManager | null {
  const value: unknown = yUndoPluginKey.getState(state);
  if (!isRecord(value)) return null;
  const manager = value.undoManager;
  return manager instanceof Y.UndoManager ? manager : null;
}

/**
 * Applies the reorders to the shared document (live mode only): each moved
 * child is deleted and a clone of it inserted at its new place, in one
 * transaction and one undo step. `select` then places the cursor in the
 * changed document (not an undo step). False, with nothing changed, when the
 * editor is not live, an order is not a permutation of the node's children, or
 * the shared document does not match the editor's.
 */
export function applyLiveReorder(view: EditorView, reorders: Reorder[], select?: (state: EditorState) => Transaction | null): boolean {
  const { state } = view;
  const binding = bindingOf(state);
  if (binding === null) return false;
  const plans: { parent: Y.XmlFragment | Y.XmlElement; order: number[]; moved: Set<number> }[] = [];
  for (const reorder of reorders) {
    const found = elementAt(binding, state.doc, reorder.path);
    if (found === null || reorder.order.length !== found.node.childCount || !isPermutation(reorder.order)) return false;
    const moved = movedOf(reorder);
    if (moved.size > 0) plans.push({ parent: found.parent, order: reorder.order, moved });
  }
  if (plans.length === 0) return true;
  const manager = undoManagerOf(state);
  manager?.stopCapturing();
  binding.doc.transact(() => {
    for (const { parent, order, moved } of plans) {
      const clones = new Map<number, Y.XmlElement>();
      for (const index of moved) {
        const child: unknown = parent.get(index);
        if (child instanceof Y.XmlElement) clones.set(index, child.clone());
      }
      for (const index of [...moved].sort((a, b) => b - a)) parent.delete(index, 1);
      order.forEach((index, place) => {
        const clone = clones.get(index);
        if (clone !== undefined) parent.insert(place, [clone]);
      });
    }
  }, ySyncPluginKey);
  manager?.stopCapturing();
  const tr = select?.(view.state) ?? null;
  if (tr !== null) view.dispatch(tr.setMeta("addToHistory", false).scrollIntoView());
  return true;
}
