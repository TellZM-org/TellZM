/**
 * Two people typing at the very same spot keep their own runs of characters
 * together (spec 079 T109).
 *
 * The cause, found before this change: when a change arrives from the shared
 * document, y-prosemirror replaces the whole page and puts the local selection
 * back through Yjs relative positions it took just before
 * (`beforeTransactionSelection`). It takes them with `assoc` 0, which ties a
 * caret to the character on its RIGHT, or to the end of the text. Text the
 * other person inserts exactly at the caret goes in before that character, so
 * the caret is carried past it, and the next local key lands after the other
 * person's letter: `[A001]` and `[B001]` became `[[AB000011]]` (Phase 14).
 *
 * The fix: a collapsed caret inside text is tied to the character on its LEFT
 * (`assoc` -1), so someone else's insertion at the caret stays after it, as in
 * other co-editors. An insertion anywhere before the caret still moves it
 * along; a selected range is left as y-prosemirror keeps it.
 *
 * How: y-prosemirror takes the positions in the shared document's
 * `beforeAllTransactions` event, only when none are set yet. This plugin
 * listens to `beforeTransaction`, which Yjs emits right after it for the same
 * transaction, and replaces the caret's position with the left-tied one.
 *
 * Two kinds of transaction are left alone (batch A fix round 1): the undo
 * manager's (an undo or a redo puts back the selection it saved with the step;
 * a left-tied caret would land before redone text) and this editor's own
 * writes into the shared document (`ySyncPluginKey`), whose selection the
 * binding does not restore.
 *
 * The caret stays in its block when the block is re-created under the same
 * `blockId` (T084, item 2): a server write that replaces it, a move. The
 * relative position then points into the deleted element, y-prosemirror cannot
 * place it and the caret fell to the end of the page, where the next keys
 * landed. The block the caret is in, its offset there and the text before it
 * are noted before a change from the room; once every transaction of it is
 * over (the rescue of this person's text included), a caret that is no longer
 * in that block is put back into the block with that id: at the same offset
 * when the text before it is the same (a move), else at the block's end (a
 * replace: the content is another).
 *
 * A change of this person's too large to store is taken back on the screen
 * (`LIVE_DROP_ORIGIN`, T084 review round 1, finding 4): the caret, which was
 * after it, has nothing to stand on and fell into the next block. Where the
 * caret was before a large change of this editor is kept (as a relative
 * position); when that change is taken back, the caret goes back there.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "y-prosemirror";
import { LIVE_DROP_ORIGIN } from "./PageLiveProvider";
import * as Y from "yjs";

type Mapping = Parameters<typeof absolutePositionToRelativePosition>[2];

/** The parts of y-prosemirror's binding this plugin reads and sets. */
type Binding = {
  type: Y.XmlFragment;
  doc: Y.Doc;
  mapping: Mapping;
  prosemirrorView: EditorView | null;
  beforeTransactionSelection: unknown;
};

function bindingOf(view: EditorView): Binding | null {
  const state: unknown = ySyncPluginKey.getState(view.state);
  if (typeof state !== "object" || state === null || !("binding" in state)) return null;
  const binding: unknown = state.binding;
  if (typeof binding !== "object" || binding === null) return null;
  if (!("type" in binding) || !(binding.type instanceof Y.XmlFragment)) return null;
  if (!("doc" in binding) || !(binding.doc instanceof Y.Doc)) return null;
  if (!("mapping" in binding) || !(binding.mapping instanceof Map)) return null;
  if (!("beforeTransactionSelection" in binding)) return null;
  // Checked above: y-prosemirror's ProsemirrorBinding.
  return binding as Binding;
}

/** The caret at `pos` as a relative position tied to the character before it, or null where it is not inside text. */
export function leftTiedCaret(binding: Binding, pos: number): Y.RelativePosition | null {
  const relative = absolutePositionToRelativePosition(pos, binding.type, binding.mapping);
  const absolute = Y.createAbsolutePositionFromRelativePosition(relative, binding.doc);
  if (absolute === null || !(absolute.type instanceof Y.XmlText)) return null;
  return Y.createRelativePositionFromTypeIndex(absolute.type, absolute.index, -1);
}

function keepCaretLeft(binding: Binding, transaction: Y.Transaction): void {
  if (transaction.origin instanceof Y.UndoManager || transaction.origin === ySyncPluginKey) return;
  const view = binding.prosemirrorView;
  if (view === null) return;
  const { selection } = view.state;
  if (!(selection instanceof TextSelection) || !selection.empty) return;
  const caret = leftTiedCaret(binding, selection.head);
  if (caret === null) return;
  binding.beforeTransactionSelection = { type: selection.toJSON().type, anchor: caret, head: caret };
}

/** A caret's place by block: the top-level block's id, the offset from the block's start and the text before it. */
type CaretPlace = { blockId: string; offset: number; before: string };

function caretPlace(view: EditorView): CaretPlace | null {
  const { doc, selection } = view.state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const $head = doc.resolve(selection.head);
  if ($head.depth < 1) return null;
  const id: unknown = $head.node(1).attrs.blockId;
  if (typeof id !== "string" || id === "") return null;
  const start = $head.before(1);
  return { blockId: id, offset: selection.head - start, before: doc.textBetween(start, selection.head, "\n", "\ufffc") };
}

/** An element's `blockId` as it was set, also on an element deleted in this transaction (`getAttribute` skips it). */
function blockIdAsSet(element: Y.XmlElement): unknown {
  const item = element._map.get("blockId");
  if (item === undefined) return undefined;
  const content = item.content.getContent();
  return content[content.length - 1];
}

/** Puts a caret that left its block back into the block with that id, if there is one. */
function restoreCaret(view: EditorView, place: CaretPlace): void {
  const { doc, selection } = view.state;
  let block: { pos: number; size: number } | null = null;
  for (let i = 0, pos = 0; i < doc.childCount && block === null; i++) {
    const node = doc.child(i);
    if (node.attrs.blockId === place.blockId) block = { pos, size: node.nodeSize };
    pos += node.nodeSize;
  }
  if (block === null) return; // really deleted: nothing to stay in
  const head = Math.min(selection.head, doc.content.size);
  if (head > block.pos && head < block.pos + block.size) return; // still in it
  const end = block.pos + block.size - 1;
  const same = block.pos + place.offset <= end && doc.textBetween(block.pos, block.pos + place.offset, "\n", "\ufffc") === place.before;
  const at = same ? Math.max(block.pos + 1, block.pos + place.offset) : end;
  const caret = TextSelection.near(doc.resolve(at), -1);
  view.dispatch(view.state.tr.setSelection(caret).setMeta("addToHistory", false));
}

/** A change of the editor growing the page by at least this much may be too large to store (1 MiB holds far more). */
const LARGE_CHANGE_POSITIONS = 8_192;

export const LiveCaret = Extension.create({
  name: "pageDocLiveCaret",
  addProseMirrorPlugins: () => {
    let bound: Binding | null = null;
    /** Where the caret was before the last large change of this editor. */
    let beforeLarge: Y.RelativePosition | null = null;
    return [
      new Plugin({
        key: new PluginKey("pageDocLiveCaret"),
        filterTransaction(tr, state) {
          if (bound !== null && tr.docChanged && tr.getMeta(ySyncPluginKey) === undefined && tr.doc.content.size - state.doc.content.size >= LARGE_CHANGE_POSITIONS) {
            beforeLarge = absolutePositionToRelativePosition(state.selection.from, bound.type, bound.mapping);
          }
          return true;
        },
        view: (view) => {
          const binding = bindingOf(view);
          if (binding === null) return {};
          bound = binding;
          let dropped = false;
          /** Whether this change of the document came from this editor. */
          let local = false;
          let place: CaretPlace | null = null;
          let noted = false;
          /** Whether a transaction of this change deleted the element of the caret's block (it was re-created). */
          let recreated = false;
          const before = (transaction: Y.Transaction) => {
            if (transaction.origin === LIVE_DROP_ORIGIN) dropped = true;
            if (transaction.origin === ySyncPluginKey) local = true;
            keepCaretLeft(binding, transaction);
            if (noted || transaction.origin instanceof Y.UndoManager || transaction.origin === ySyncPluginKey) return;
            noted = true;
            place = caretPlace(view);
          };
          const changed = (transaction: Y.Transaction) => {
            const id = place?.blockId;
            if (id === undefined || recreated) return;
            Y.iterateDeletedStructs(transaction, transaction.deleteSet, (struct) => {
              if (recreated || !(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentType)) return;
              const type = struct.content.type;
              if (type instanceof Y.XmlElement && blockIdAsSet(type) === id) recreated = true;
            });
          };
          const after = () => {
            const kept = place;
            const again = recreated;
            noted = false;
            recreated = false;
            place = null;
            if (local) {
              local = false;
              // A take-back comes in a microtask queued while the change was being written, so it runs before this
              // one. After it, the place before a large change of this editor is forgotten: the change was kept,
              // and a later take-back must not send the caret back there (review round 2, C).
              const large = beforeLarge;
              if (large !== null) {
                queueMicrotask(() => {
                  if (beforeLarge === large) beforeLarge = null;
                });
              }
            }
            if (dropped) {
              dropped = false;
              const back = beforeLarge === null ? null : relativePositionToAbsolutePosition(binding.doc, binding.type, beforeLarge, binding.mapping);
              beforeLarge = null;
              if (back !== null && !view.isDestroyed) {
                const caret = TextSelection.near(view.state.doc.resolve(Math.min(back, view.state.doc.content.size)), -1);
                view.dispatch(view.state.tr.setSelection(caret).setMeta("addToHistory", false));
              }
              return;
            }
            // Only when the caret's block was deleted and inserted again: any other change leaves the caret alone.
            if (kept !== null && again && !view.isDestroyed) restoreCaret(view, kept);
          };
          binding.doc.on("beforeTransaction", before);
          binding.doc.on("afterTransaction", changed);
          binding.doc.on("afterAllTransactions", after);
          return {
            destroy: () => {
              bound = null;
              binding.doc.off("beforeTransaction", before);
              binding.doc.off("afterTransaction", changed);
              binding.doc.off("afterAllTransactions", after);
            },
          };
        },
      }),
    ];
  },
});
