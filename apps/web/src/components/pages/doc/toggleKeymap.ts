/**
 * Toggles that can be edited from the keyboard (spec 079 T094).
 *
 * Whether a toggle is open belongs to the person looking at it: it is plugin
 * state (a node decoration per open toggle, mapped through every change), never
 * an attribute, so it is never saved and never shared. Opening or closing is a
 * transaction with only a meta, which changes no document and starts no save.
 *
 * - A selection that lands inside a closed toggle's body (a click, a search, a
 *   remote change) opens that toggle.
 * - Enter in the summary opens the toggle and puts the cursor at the start of
 *   the body.
 * - ArrowDown in the summary of an open toggle with an empty body, or a click
 *   in that empty body, creates one empty paragraph there (a user edit; never
 *   on mount).
 * - In a closed toggle, ArrowDown in the summary and ArrowRight at its end go to
 *   the block after the toggle, never into the hidden body.
 * - Backspace at the start of an empty body returns to the end of the summary.
 *
 * A change from the shared document (live mode) replaces the whole page, so
 * positions mapped through it are lost: there the open toggles are found again
 * by their key, the block ids (or, for a node without one, the place among its
 * siblings) from the top of the page down to the toggle (spec 079 Phase 7, trap 6).
 */
import { Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { isFromYjs } from "./remoteOrigin";

export type ToggleOpenMeta = { pos: number; open: boolean };

export const toggleOpenKey = new PluginKey<DecorationSet>("pageDocToggleOpen");

const OPEN_SPEC = "pageDocToggleOpen";

function openDecoration(pos: number, node: PMNode): Decoration {
  return Decoration.node(pos, pos + node.nodeSize, {}, { [OPEN_SPEC]: true });
}

/** Whether the toggle starting at `pos` is open in this state. */
export function isToggleOpen(state: EditorState, pos: number): boolean {
  const set = toggleOpenKey.getState(state);
  if (set === undefined) return false;
  return set.find(pos, pos + 1, (spec: Record<string, unknown>) => spec[OPEN_SPEC] === true).some((deco) => deco.from === pos);
}

/** Whether a node view's decorations mark its toggle open. */
export function decorationsSayOpen(decorations: readonly { spec: unknown }[]): boolean {
  return decorations.some((deco) => typeof deco.spec === "object" && deco.spec !== null && (deco.spec as Record<string, unknown>)[OPEN_SPEC] === true);
}

function setOpen(set: DecorationSet, doc: PMNode, pos: number, open: boolean): DecorationSet {
  const node = doc.nodeAt(pos);
  if (node === null || node.type.name !== "toggle") return set;
  const existing = set.find(pos, pos + 1, (spec: Record<string, unknown>) => spec[OPEN_SPEC] === true).filter((deco) => deco.from === pos);
  const without = existing.length > 0 ? set.remove(existing) : set;
  return open ? without.add(doc, [openDecoration(pos, node)]) : without;
}

/** The positions of the toggles whose body holds `$pos`. */
function togglesHoldingInBody($pos: ResolvedPos): number[] {
  const found: number[] = [];
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === "toggleBody" && depth > 1 && $pos.node(depth - 1).type.name === "toggle") found.push($pos.before(depth - 1));
  }
  return found;
}

/** The toggles of a document by key: block ids, or `#<index>` for a node without one, from the top down. */
function togglesByKey(doc: PMNode): Map<string, number> {
  const found = new Map<string, number>();
  const walk = (parent: PMNode, start: number, prefix: string) => {
    parent.forEach((node, offset, index) => {
      const id: unknown = node.attrs.blockId;
      const key = `${prefix}/${typeof id === "string" && id !== "" ? id : `#${index}`}`;
      const pos = start + offset;
      if (node.type.name === "toggle" && !found.has(key)) found.set(key, pos);
      if (!node.isTextblock && !node.isLeaf) walk(node, pos + 1, key);
    });
  };
  walk(doc, 0, "");
  return found;
}

/** The open toggles of the document before a change from the shared document, found again after it. */
function reopenByKey(set: DecorationSet, before: PMNode, after: PMNode): DecorationSet {
  const open = new Set<string>();
  for (const [key, pos] of togglesByKey(before)) if (isOpenIn(set, pos)) open.add(key);
  if (open.size === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  for (const [key, pos] of togglesByKey(after)) {
    const node = after.nodeAt(pos);
    if (open.has(key) && node !== null) decorations.push(openDecoration(pos, node));
  }
  return DecorationSet.create(after, decorations);
}

function applyToggleState(tr: Transaction, set: DecorationSet, newState: EditorState): DecorationSet {
  let next = tr.docChanged && isFromYjs(tr) ? reopenByKey(set, tr.before, tr.doc) : set.map(tr.mapping, tr.doc);
  const meta: unknown = tr.getMeta(toggleOpenKey);
  if (typeof meta === "object" && meta !== null && typeof (meta as ToggleOpenMeta).pos === "number") {
    const { pos, open } = meta as ToggleOpenMeta;
    next = setOpen(next, tr.doc, pos, open === true);
  }
  // A selection inside a closed toggle's body opens it.
  const { $from, $to } = newState.selection;
  for (const pos of [...togglesHoldingInBody($from), ...togglesHoldingInBody($to)]) {
    if (!isOpenIn(next, pos)) next = setOpen(next, tr.doc, pos, true);
  }
  return next;
}

function isOpenIn(set: DecorationSet, pos: number): boolean {
  return set.find(pos, pos + 1, (spec: Record<string, unknown>) => spec[OPEN_SPEC] === true).some((deco) => deco.from === pos);
}

/** The toggle whose summary holds the selection's head: its position, node and depth. */
function summaryToggle(state: EditorState): { pos: number; node: PMNode; depth: number } | null {
  const { $head, empty } = state.selection;
  if (!empty || $head.parent.type.name !== "toggleSummary" || $head.depth < 2) return null;
  const depth = $head.depth - 1;
  const node = $head.node(depth);
  if (node.type.name !== "toggle") return null;
  return { pos: $head.before(depth), node, depth };
}

/** Where the toggle's body node starts. */
function bodyPos(togglePos: number, toggle: PMNode): number {
  return togglePos + 1 + (toggle.firstChild?.nodeSize ?? 0);
}

type Dispatch = ((tr: Transaction) => void) | undefined;

/** Opens the toggle and puts the cursor at the start of its body, creating an empty paragraph there when it has none to start in. */
function enterBody(state: EditorState, dispatch: Dispatch, toggle: { pos: number; node: PMNode }): boolean {
  const body = toggle.node.lastChild;
  const paragraph = state.schema.nodes.paragraph;
  if (body === null || body.type.name !== "toggleBody" || paragraph === undefined) return false;
  if (dispatch === undefined) return true;
  const start = bodyPos(toggle.pos, toggle.node) + 1;
  const first = body.firstChild;
  const tr = state.tr;
  if (first === null || !(first.type === paragraph && first.content.size === 0)) tr.insert(start, paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, start + 1));
  tr.setMeta(toggleOpenKey, { pos: toggle.pos, open: true } satisfies ToggleOpenMeta);
  dispatch(tr.scrollIntoView());
  return true;
}

/** Leaves a closed toggle downwards: the first place after it, or a new empty paragraph after it when there is none. */
function leaveAfter(state: EditorState, dispatch: Dispatch, toggle: { pos: number; node: PMNode }): boolean {
  if (dispatch === undefined) return true;
  const after = toggle.pos + toggle.node.nodeSize;
  const $after = state.doc.resolve(after);
  const next = after < $after.end() ? Selection.findFrom(state.doc.resolve(after), 1, false) : null;
  const tr = state.tr;
  if (next !== null && next.from >= after) {
    tr.setSelection(next);
  } else {
    const paragraph = state.schema.nodes.paragraph;
    if (paragraph === undefined || !$after.parent.canReplaceWith($after.index(), $after.index(), paragraph)) return false;
    tr.insert(after, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  }
  dispatch(tr.scrollIntoView());
  return true;
}

export function toggleEnter(state: EditorState, dispatch: Dispatch): boolean {
  const toggle = summaryToggle(state);
  return toggle === null ? false : enterBody(state, dispatch, toggle);
}

export function toggleArrowDown(state: EditorState, dispatch: Dispatch): boolean {
  const toggle = summaryToggle(state);
  if (toggle === null) return false;
  if (!isToggleOpen(state, toggle.pos)) return leaveAfter(state, dispatch, toggle);
  const body = toggle.node.lastChild;
  if (body !== null && body.childCount === 0) return enterBody(state, dispatch, toggle);
  return false;
}

export function toggleArrowRight(state: EditorState, dispatch: Dispatch): boolean {
  const toggle = summaryToggle(state);
  if (toggle === null || isToggleOpen(state, toggle.pos)) return false;
  const { $head } = state.selection;
  if ($head.parentOffset !== $head.parent.content.size) return false;
  return leaveAfter(state, dispatch, toggle);
}

export function toggleBackspace(state: EditorState, dispatch: Dispatch): boolean {
  const { $head, empty } = state.selection;
  if (!empty || $head.parentOffset !== 0 || $head.parent.content.size !== 0 || $head.depth < 3) return false;
  const body = $head.node($head.depth - 1);
  const toggle = $head.node($head.depth - 2);
  if (body.type.name !== "toggleBody" || toggle.type.name !== "toggle" || body.childCount !== 1) return false;
  if (dispatch === undefined) return true;
  const paragraphStart = $head.before($head.depth);
  const togglePos = $head.before($head.depth - 2);
  const summaryEnd = togglePos + 1 + (toggle.firstChild?.nodeSize ?? 2) - 1;
  const tr = state.tr.delete(paragraphStart, paragraphStart + $head.parent.nodeSize);
  tr.setSelection(TextSelection.create(tr.doc, summaryEnd));
  dispatch(tr.scrollIntoView());
  return true;
}

/** A click in an open toggle's empty body: one empty paragraph there, with the cursor in it. */
function clickEmptyBody(view: EditorView, event: MouseEvent): boolean {
  if (!view.editable) return false;
  const target = event.target instanceof Element ? event.target.closest("[data-toggle-body]") : null;
  if (target === null || !view.dom.contains(target)) return false;
  let inside: number;
  try {
    inside = view.posAtDOM(target, 0);
  } catch {
    return false;
  }
  const $inside = view.state.doc.resolve(inside);
  if ($inside.parent.type.name !== "toggleBody" || $inside.parent.childCount !== 0) return false;
  const paragraph = view.state.schema.nodes.paragraph;
  if (paragraph === undefined) return false;
  const tr = view.state.tr.insert(inside, paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, inside + 1));
  view.dispatch(tr);
  view.focus();
  event.preventDefault();
  return true;
}

export function toggleOpenPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: toggleOpenKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, set, _old, newState) => applyToggleState(tr, set, newState),
    },
    props: {
      decorations: (state) => toggleOpenKey.getState(state),
      handleDOMEvents: { mousedown: clickEmptyBody },
    },
  });
}
