/**
 * No local change gives an element of the shared document another block's
 * content (spec 079, Phase 7 fix round 2, N1).
 *
 * y-prosemirror writes a change of the editor into the shared document by
 * diffing the two child lists position by position: when a change both
 * removes and adds top-level blocks (text dragged across blocks, a paste over
 * a selection across blocks, a move written as a delete and an insert), the
 * elements in between are rewritten in place, the element of one block given
 * another block's id and text, and what another person is typing into it lands
 * in the wrong block.
 *
 * So, in the binding's write path, before its diff and in the same Yjs
 * transaction (one undo step for the person), the page's top-level elements
 * are lined up with the editor's blocks by `blockId`: the element of a block
 * that is gone is deleted, the element of a block that changed place is
 * deleted and a copy of it inserted at its new place (the fewest such), and a
 * new block gets a new element carrying only its id. The binding's diff then
 * meets the two lists in the same order, so it only ever updates an element
 * with the block of the same id. Text typed meanwhile by others into a block
 * whose element moved is put back by `liveRescue.ts`.
 *
 * Only top-level blocks carry an id: a page where any top-level block lacks
 * one, or carries the same one twice, is left to the binding as before.
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { ProsemirrorBinding, ySyncPluginKey } from "y-prosemirror";
import * as Y from "yjs";
import { keptOf } from "./liveMove";

function blockIdOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The ids of the page's blocks in order, or null when one has none or two share one. */
function idsOfDoc(doc: PMNode): string[] | null {
  const ids: string[] = [];
  let valid = true;
  doc.forEach((node) => {
    const id = blockIdOf(node.attrs.blockId);
    if (id === null) valid = false;
    else ids.push(id);
  });
  return valid && new Set(ids).size === ids.length ? ids : null;
}

function idsOfFragment(elements: unknown[]): string[] | null {
  const ids: string[] = [];
  for (const element of elements) {
    if (!(element instanceof Y.XmlElement)) return null;
    const id = blockIdOf(element.getAttribute("blockId"));
    if (id === null) return null;
    ids.push(id);
  }
  return new Set(ids).size === ids.length ? ids : null;
}

/**
 * Lines up the top-level elements of the binding's fragment with the blocks of
 * `doc` by id (see the top of this file). Writes nothing when they already are.
 */
export function alignTopLevel(binding: ProsemirrorBinding, doc: PMNode): void {
  const fragment = binding.type;
  const elements = fragment.toArray();
  const before = idsOfFragment(elements);
  const after = idsOfDoc(doc);
  if (before === null || after === null) return;
  if (before.length === after.length && before.every((id, i) => id === after[i])) return;
  const placeOf = new Map(after.map((id, i) => [id, i]));
  const order = before.flatMap((id) => {
    const place = placeOf.get(id);
    return place === undefined ? [] : [place];
  });
  const kept = keptOf(order);
  const keptIds = new Set(after.filter((_id, i) => kept.has(i)));
  // Copies of the elements that change place, made before anything is deleted.
  const copies = new Map<string, Y.XmlElement>();
  elements.forEach((element, i) => {
    const id = before[i]!;
    if (placeOf.has(id) && !keptIds.has(id) && element instanceof Y.XmlElement) copies.set(id, element.clone());
  });
  for (let i = elements.length - 1; i >= 0; i--) {
    if (keptIds.has(before[i]!)) continue;
    const element = elements[i];
    if (element !== undefined) binding.mapping.delete(element);
    fragment.delete(i, 1);
  }
  let index = 0;
  doc.forEach((node, _offset, i) => {
    const id = after[i]!;
    if (!keptIds.has(id)) {
      const element = copies.get(id) ?? new Y.XmlElement(node.type.name);
      if (!copies.has(id)) element.setAttribute("blockId", id);
      fragment.insert(index, [element]);
    }
    index += 1;
  });
}

const guarded = new WeakSet<ProsemirrorBinding>();

function guard(state: EditorState): void {
  const value: unknown = ySyncPluginKey.getState(state);
  const binding: unknown = typeof value === "object" && value !== null && "binding" in value ? value.binding : null;
  if (!(binding instanceof ProsemirrorBinding) || guarded.has(binding)) return;
  guarded.add(binding);
  const write = binding._prosemirrorChanged.bind(binding);
  binding._prosemirrorChanged = (doc: PMNode) => {
    // One transaction with the binding's own write: one undo step.
    binding.doc.transact(() => {
      alignTopLevel(binding, doc);
      write(doc);
    }, ySyncPluginKey);
  };
}

/** Puts the guard into the live binding's write path (see the top of this file). */
export const LiveWriteGuard = Extension.create({
  name: "pageDocLiveWriteGuard",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("pageDocLiveWriteGuard"),
        view: (view) => {
          guard(view.state);
          return {};
        },
      }),
    ];
  },
});
