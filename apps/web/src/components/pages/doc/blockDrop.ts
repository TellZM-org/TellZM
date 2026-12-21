/**
 * Where a drag lands in the page document, and the line that shows it (spec
 * 079, phase 6 fix round 1, I2).
 *
 * - A block dragged by its handle always lands between top-level blocks: the
 *   one under the pointer, before it in its upper half and after it in its
 *   lower half. The node itself moves, with its id, in one transaction (one
 *   undo step).
 * - A dragged slice that holds an island lands there too: an island has a row
 *   of its own only at the top level, so one dropped inside another block
 *   would lose its row at the next save.
 * - Any other drag (selected text) lands where ProseMirror puts it, as before.
 *
 * The line is this plugin's, for every drag: StarterKit's drop cursor is off in
 * the browser editor (`extensions.ts`), because it cannot be told about the
 * top-level rule and would show a place the drop does not use.
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode, Slice } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";
import { dropPoint } from "@tiptap/pm/transform";

type HandleDrag = { pos: number; id: string | null; onGone?: () => void };

/** The block a handle drag carries, per editor view, from dragstart to drop or dragend. */
const handleDrags = new WeakMap<EditorView, HandleDrag>();

/**
 * A drag by the handle of the top-level block at `pos` begins. A block with an
 * id is found by it at the drop; when it is gone then nothing moves and
 * `onGone` is called (fix round 2, N3).
 */
export function startHandleDrag(view: EditorView, pos: number, onGone?: () => void): void {
  const node = view.state.doc.nodeAt(pos);
  const id: unknown = node?.attrs.blockId;
  handleDrags.set(view, { pos, id: typeof id === "string" && id !== "" ? id : null, onGone });
}

export function endHandleDrag(view: EditorView): void {
  handleDrags.delete(view);
  clearIndicator(view);
}

function holdsIsland(slice: Slice): boolean {
  let found = false;
  slice.content.descendants((node) => {
    if (node.type.name === "island") found = true;
    return !found;
  });
  return found;
}

/**
 * The boundary between top-level blocks nearest the pointer: before the block
 * under it in its upper half, after it in its lower half (after it when there
 * is no layout). Null when the pointer is not over the document.
 */
export function topLevelDropPos(view: EditorView, coords: { left: number; top: number }): number | null {
  const found = view.posAtCoords(coords);
  if (found === null) return null;
  const { doc } = view.state;
  const $pos = doc.resolve(Math.max(0, Math.min(found.pos, doc.content.size)));
  if ($pos.depth === 0) return $pos.pos;
  const index = $pos.index(0);
  const start = $pos.before(1);
  const node = doc.child(index);
  const dom = view.nodeDOM(start);
  if (dom instanceof HTMLElement) {
    const box = dom.getBoundingClientRect();
    if (box.height > 0 && coords.top < box.top + box.height / 2) return start;
  }
  return start + node.nodeSize;
}

/** Where the current drag would land, and whether it is one of the top-level rule. */
function placeOf(view: EditorView, event: DragEvent): { pos: number; topLevel: boolean } | null {
  const coords = { left: event.clientX, top: event.clientY };
  const slice = view.dragging?.slice ?? null;
  if (handleDrags.has(view) || (slice !== null && holdsIsland(slice))) {
    const pos = topLevelDropPos(view, coords);
    return pos === null ? null : { pos, topLevel: true };
  }
  const found = view.posAtCoords(coords);
  if (found === null) return null;
  const point = slice !== null ? dropPoint(view.state.doc, found.pos, slice) : null;
  return { pos: point ?? found.pos, topLevel: false };
}

type IndicatorState = { pos: number | null; decorations: DecorationSet };

const dropKey = new PluginKey<IndicatorState>("pageDocBlockDrop");
const EMPTY: IndicatorState = { pos: null, decorations: DecorationSet.empty };

function indicatorAt(state: EditorState, pos: number): DecorationSet {
  const $pos = state.doc.resolve(pos);
  const inline = $pos.parent.inlineContent;
  const widget = Decoration.widget(
    pos,
    () => {
      const element = document.createElement(inline ? "span" : "div");
      element.className = "page-doc-drop-indicator";
      element.setAttribute("aria-hidden", "true");
      return element;
    },
    { side: -1, key: `drop-${pos}-${inline ? "i" : "b"}` },
  );
  return DecorationSet.create(state.doc, [widget]);
}

function showIndicator(view: EditorView, pos: number): void {
  if (dropKey.getState(view.state)?.pos === pos) return;
  view.dispatch(view.state.tr.setMeta(dropKey, { pos }).setMeta("addToHistory", false));
}

function clearIndicator(view: EditorView): void {
  if (view.isDestroyed || (dropKey.getState(view.state)?.pos ?? null) === null) return;
  view.dispatch(view.state.tr.setMeta(dropKey, { pos: null }).setMeta("addToHistory", false));
}

function moveTopLevel(view: EditorView, drag: HandleDrag, pos: number): void {
  const { doc } = view.state;
  let from = -1;
  let node: PMNode | null = null;
  doc.forEach((child, offset) => {
    if (node !== null) return;
    if (drag.id !== null ? child.attrs.blockId === drag.id : offset === drag.pos) {
      from = offset;
      node = child;
    }
  });
  if (node === null || from < 0) {
    drag.onGone?.();
    return;
  }
  const moved: PMNode = node;
  const to = from + moved.nodeSize;
  if (pos >= from && pos <= to) return;
  const tr = view.state.tr.delete(from, to);
  const at = tr.mapping.map(pos);
  tr.insert(at, moved);
  const landed = tr.doc.nodeAt(at);
  if (landed !== null && NodeSelection.isSelectable(landed) && (landed.isAtom || landed.isLeaf)) tr.setSelection(NodeSelection.create(tr.doc, at));
  else tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
  view.dispatch(tr.setMeta("uiEvent", "drop").scrollIntoView());
  view.focus();
}

function dropSliceAt(view: EditorView, slice: Slice, moved: boolean, pos: number): void {
  const tr = view.state.tr;
  if (moved) tr.deleteSelection();
  const at = tr.mapping.map(pos);
  const before = tr.doc;
  const single = slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1 ? slice.content.firstChild : null;
  if (single !== null) tr.replaceRangeWith(at, at, single);
  else tr.replaceRange(at, at, slice);
  if (tr.doc.eq(before)) return;
  view.dispatch(tr.setMeta("uiEvent", "drop").scrollIntoView());
  view.focus();
}

export const blockDrop = Extension.create({
  name: "pageDocBlockDrop",

  addProseMirrorPlugins() {
    return [
      new Plugin<IndicatorState>({
        key: dropKey,
        state: {
          init: () => EMPTY,
          apply(tr, value, _old, state) {
            const meta: unknown = tr.getMeta(dropKey);
            if (typeof meta === "object" && meta !== null && "pos" in meta) {
              const pos = (meta as { pos: unknown }).pos;
              if (typeof pos !== "number" || pos < 0 || pos > state.doc.content.size) return EMPTY;
              return { pos, decorations: indicatorAt(state, pos) };
            }
            if (value.pos === null || !tr.docChanged) return value;
            return EMPTY;
          },
        },
        props: {
          decorations: (state) => dropKey.getState(state)?.decorations ?? DecorationSet.empty,
          handleDOMEvents: {
            dragover(view, event) {
              if (!view.editable) return false;
              const place = placeOf(view, event);
              if (place === null) clearIndicator(view);
              else showIndicator(view, place.pos);
              // ProseMirror's own handler still runs and allows the drop.
              return false;
            },
            dragleave(view, event) {
              const next = event.relatedTarget;
              if (!(next instanceof Node) || !view.dom.contains(next)) clearIndicator(view);
              return false;
            },
            dragend(view) {
              endHandleDrag(view);
              return false;
            },
            drop(view) {
              // An ordinary drop is ProseMirror's; the line goes either way.
              clearIndicator(view);
              return false;
            },
          },
          handleDrop(view, event, slice, moved) {
            const handle = handleDrags.get(view);
            endHandleDrag(view);
            if (handle === undefined && !holdsIsland(slice)) return false;
            if (!view.editable) return true;
            const pos = topLevelDropPos(view, { left: event.clientX, top: event.clientY });
            // Nowhere at the top level: nothing moves, rather than landing inside a block.
            if (pos === null) return true;
            if (handle !== undefined) moveTopLevel(view, handle, pos);
            else dropSliceAt(view, slice, moved, pos);
            return true;
          },
        },
      }),
    ];
  },
});
