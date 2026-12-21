/**
 * Inserting and moving top-level blocks of the page document: what the slash
 * menu and the drag handle do (spec 079 T033), and the slash menu's places:
 * "/" opens it in any empty text block but code and a toggle's summary, and
 * it offers only the types that fit there.
 *
 * A new block is built with the package's row rule (`rowToNode`), from the
 * same defaults the old block editor inserted, so a block made here is the
 * block a row of that type reads as. Replacing an empty paragraph keeps its
 * id and its direction; a block inserted after another has no id, and the id
 * plugin gives it one in the same transaction. Moving a block moves the node
 * itself, so its id goes with it.
 */
import type { Editor } from "@tiptap/core";
import { oneUndoStep } from "./docHistory";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { OPAQUE_BLOCK_TYPE, rowToNode } from "@axon/page-doc";
import type { DocNode } from "@axon/page-doc";

type Defaults = { content: unknown; props: Record<string, unknown> };

/** What each block type starts as (the old editor's defaults). Types not listed start empty. */
const DEFAULTS: ReadonlyMap<string, Defaults> = new Map<string, Defaults>([
  ["heading", { content: "", props: { level: 2 } }],
  ["divider", { content: null, props: {} }],
  ["table", { content: { rows: [["Column 1", "Column 2", "Column 3"], ["", "", ""]] }, props: {} }],
  [
    "columnList",
    {
      content: { columns: [{ blocks: [{ type: "paragraph", content: "", props: {} }] }, { blocks: [{ type: "paragraph", content: "", props: {} }] }] },
      props: { columnCount: 2, ratio: "1:1" },
    },
  ],
  ["equation", { content: "", props: {} }],
  ["callout", { content: "", props: { emoji: "💡" } }],
  ["embed", { content: {}, props: { sourceType: "", sourceId: "", viewConfig: { layout: "table" } } }],
  [
    "form",
    {
      content: {},
      props: {
        title: "Untitled Form",
        description: "",
        fields: [],
        targetType: "base_table",
        targetId: "",
        fieldMappings: [],
        notifyOwner: false,
        submitLabel: "Submit",
        successMessage: "Submitted successfully!",
      },
    },
  ],
  ["button", { content: {}, props: { label: "Click me", actions: [] } }],
  ["bookmark", { content: { url: "" }, props: {} }],
  ["pageMention", { content: { pageId: "" }, props: {} }],
  ["taskMention", { content: { taskId: "" }, props: {} }],
  [
    "progress",
    {
      content: {
        phases: [
          { label: "Phase 1", status: "active", description: "" },
          { label: "Phase 2", status: "pending", description: "" },
          { label: "Phase 3", status: "pending", description: "" },
        ],
      },
      props: {},
    },
  ],
  ["guidance", { content: { recipe: "", quickNotes: "", decisionTree: "", links: [] }, props: {} }],
  [
    "scorecard",
    {
      content: {
        title: "Scorecard",
        items: [{ label: "Item 1", score: 0, maxScore: 3, weight: 1 }],
        thresholds: [
          { min: 70, verdict: "Pass", color: "success" },
          { min: 50, verdict: "Conditional", color: "warning" },
          { min: 0, verdict: "Fail", color: "danger" },
        ],
      },
      props: {},
    },
  ],
  ["gate", { content: { title: "Gate Review", items: [{ label: "Requirement 1", checked: false, mandatory: true }] }, props: {} }],
]);

/** Block types that are created on the server or chosen from a list first, not inserted as they are. */
export const FLOW_BLOCK_TYPES: ReadonlySet<string> = new Set(["whiteboard", "whiteboard_embed", "diagram_embed"]);

/**
 * Where a command puts its block: in place of an empty text block (`pos` is
 * that block; a top-level one keeps its id, a nested one is replaced by a
 * node without an id), or after a top-level block.
 */
export type InsertTarget = { mode: "replace"; pos: number } | { mode: "after"; pos: number };

/** Text blocks "/" does not open the menu in. */
const NO_SLASH: ReadonlySet<string> = new Set(["codeBlock", "toggleSummary"]);
/** Table cells take text, lists and headings only. */
const CELL_NODES: ReadonlySet<string> = new Set(["paragraph", "heading", "bulletList", "orderedList", "taskList"]);
/** Only a top-level node may be these (an island has a row of its own; columns hold blocks, not the other way round). */
const TOP_LEVEL_ONLY: ReadonlySet<string> = new Set(["island", "columnList"]);

/** Whether `pos` is an empty text block "/" opens the block menu in: any but code and a toggle's summary. */
export function isSlashPlace(doc: PMNode, pos: number): boolean {
  if (pos < 0 || pos >= doc.content.size) return false;
  const node = doc.nodeAt(pos);
  return node !== null && node.isTextblock && node.content.size === 0 && !NO_SLASH.has(node.type.name) && node.type.spec.code !== true;
}

/** The attributes of a nested node: no id, and the rest at their defaults. */
function nested(json: DocNode): DocNode {
  return { ...json, attrs: { ...(json.attrs ?? {}), blockId: null, props: null, dir: "auto" } };
}

/**
 * The block types of `types` that fit in place of the empty text block at
 * `pos`; null at the top level, where every type fits. Nested: no islands and
 * no columns, in a table cell only text, lists and headings, and only what the
 * schema allows there.
 */
export function allowedBlockTypes(doc: PMNode, pos: number, types: readonly string[]): ReadonlySet<string> | null {
  const $pos = doc.resolve(pos);
  if ($pos.depth === 0) return null;
  const parent = $pos.parent;
  const index = $pos.index();
  let inCell = false;
  for (let depth = $pos.depth; depth > 0; depth--) {
    const name = $pos.node(depth).type.name;
    if (name === "tableCell" || name === "tableHeader") inCell = true;
  }
  const allowed = new Set<string>();
  for (const type of types) {
    if (FLOW_BLOCK_TYPES.has(type)) continue;
    const json = blockNode(type, null, "auto");
    if (json === null || TOP_LEVEL_ONLY.has(json.type)) continue;
    if (inCell && !CELL_NODES.has(json.type)) continue;
    try {
      const node = doc.type.schema.nodeFromJSON(nested(json));
      node.check();
      if (!parent.canReplaceWith(index, index + 1, node.type)) continue;
    } catch {
      continue;
    }
    allowed.add(type);
  }
  return allowed;
}

/**
 * The document node for a new block of `type`, with the given id (or none) and
 * direction. `content`/`props` override the defaults (an embed of a chosen
 * whiteboard). Null when the type cannot be built.
 */
export function blockNode(type: string, blockId: string | null, direction: string, override?: Partial<Defaults>): DocNode | null {
  const defaults = DEFAULTS.get(type) ?? { content: "", props: {} };
  const node = rowToNode({
    id: blockId ?? "new-block",
    type,
    content: override?.content ?? defaults.content,
    props: override?.props ?? defaults.props,
    direction,
  });
  if (node === null) return null;
  return { ...node, attrs: { ...node.attrs, blockId } };
}

function directionAt(editor: Editor, pos: number): string {
  const node = editor.state.doc.nodeAt(pos);
  const dir: unknown = node?.attrs.dir;
  return typeof dir === "string" ? dir : "auto";
}

/**
 * Inserts a block of `type` at the target and puts the keyboard in it.
 * Returns false when the target is gone or the block cannot be built.
 */
export function insertBlock(editor: Editor, type: string, target: InsertTarget, override?: Partial<Defaults>, givenId?: string): boolean {
  const { state } = editor;
  if (target.pos < 0 || target.pos >= state.doc.content.size) return false;
  const at = state.doc.nodeAt(target.pos);
  const $at = state.doc.resolve(target.pos);
  if (at === null) return false;
  const inside = $at.depth > 0;
  if (inside && target.mode !== "replace") return false;
  const keepId = target.mode === "replace" && !inside ? (typeof at.attrs.blockId === "string" && at.attrs.blockId !== "" ? at.attrs.blockId : null) : null;
  const direction = target.mode === "replace" && !inside ? directionAt(editor, target.pos) : "auto";
  const built = blockNode(type, inside ? null : givenId ?? keepId, direction, override);
  if (built === null) return false;
  if (inside && TOP_LEVEL_ONLY.has(built.type)) return false;
  const json = inside ? nested(built) : built;
  let node;
  try {
    node = state.schema.nodeFromJSON(json);
    node.check();
  } catch {
    return false;
  }
  if (inside && !$at.parent.canReplaceWith($at.index(), $at.index() + 1, node.type)) return false;
  const tr = state.tr;
  let start: number;
  if (target.mode === "replace") {
    tr.replaceWith(target.pos, target.pos + at.nodeSize, node);
    start = target.pos;
  } else {
    start = target.pos + at.nodeSize;
    tr.insert(start, node);
  }
  const inserted = tr.doc.nodeAt(start);
  if (inserted !== null && (inserted.isAtom || inserted.isLeaf) && NodeSelection.isSelectable(inserted)) {
    tr.setSelection(NodeSelection.create(tr.doc, start));
  } else {
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(start + 1, tr.doc.content.size)), 1));
  }
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

/** The top-level block holding `pos`: its index and start. */
export function topLevelAt(editor: Editor, pos: number): { index: number; pos: number } | null {
  const { doc } = editor.state;
  if (doc.childCount === 0) return null;
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  const index = $pos.depth === 0 ? Math.min($pos.index(0), doc.childCount - 1) : $pos.index(0);
  let start = 0;
  for (let i = 0; i < index; i++) start += doc.child(i).nodeSize;
  return { index, pos: start };
}

/** The start of the top-level block with this id, or null. */
export function topLevelById(editor: Editor, id: string): { index: number; pos: number } | null {
  let found: { index: number; pos: number } | null = null;
  editor.state.doc.forEach((node, pos, index) => {
    if (found === null && node.attrs.blockId === id) found = { index, pos };
  });
  return found;
}

/**
 * Moves the top-level block at `index` one place up (-1) or down (+1). The
 * node itself moves, with its id. Returns its new place (1-based) and the
 * number of blocks, or null when it cannot move that way.
 */
export function moveBlock(editor: Editor, index: number, delta: -1 | 1): { position: number; count: number } | null {
  const { state } = editor;
  const { doc } = state;
  const target = index + delta;
  if (index < 0 || index >= doc.childCount || target < 0 || target >= doc.childCount) return null;
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  const node = doc.child(index);
  const tr = state.tr.delete(pos, pos + node.nodeSize);
  const insertAt = delta < 0 ? pos - doc.child(target).nodeSize : pos + doc.child(target).nodeSize;
  tr.insert(insertAt, node);
  const moved = tr.doc.nodeAt(insertAt);
  if (moved !== null && NodeSelection.isSelectable(moved) && (moved.isAtom || moved.isLeaf)) tr.setSelection(NodeSelection.create(tr.doc, insertAt));
  else tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 1)));
  editor.view.dispatch(oneUndoStep(tr).scrollIntoView());
  return { position: target + 1, count: tr.doc.childCount };
}

/** The cursor in the top-level block at `index`: the block selected when it is an atom, else its start. */
export function selectTopLevel(tr: Transaction, index: number): Transaction {
  const { doc } = tr;
  if (index < 0 || index >= doc.childCount) return tr;
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  const node = doc.child(index);
  if (NodeSelection.isSelectable(node) && (node.isAtom || node.isLeaf)) return tr.setSelection(NodeSelection.create(doc, pos));
  return tr.setSelection(TextSelection.near(doc.resolve(pos + 1)));
}

// ─── The block menu (spec 079 T099) ───────────────────────────────────────────

/**
 * Why the block at `index` cannot be duplicated, or null when it can: only an
 * opaque block, which holds nothing to copy. Columns, toggles and callouts that
 * hold an island are copied with it, its type and settings as the old Clone
 * copied them (fix round 1, I2).
 */
export function duplicateBlocked(editor: Editor, index: number): string | null {
  const { doc } = editor.state;
  if (index < 0 || index >= doc.childCount) return "This block is gone.";
  const node = doc.child(index);
  if (node.type.name === "island" && node.attrs.blockType === OPAQUE_BLOCK_TYPE) return "This block cannot be copied here.";
  return null;
}

/** A deep copy of a node, every attribute object its own: a copy's settings never share an object with the original's. */
function copyOf(node: PMNode, blockId: string): PMNode {
  const json: DocNode = structuredClone(node.toJSON());
  return node.type.schema.nodeFromJSON({ ...json, attrs: { ...json.attrs, blockId } });
}

/**
 * Puts a copy of the top-level block at `index` right after it, under a new
 * id (nested nodes carry none), with an island's type, content and settings
 * copied as the old editor's Clone did: a whiteboard copy shows the same
 * whiteboard, a form copy is a new form with no submissions. One transaction,
 * one undo step; the cursor goes into the copy. Returns the copy's id, or null.
 */
export function duplicateBlock(editor: Editor, index: number, newId: string): string | null {
  if (duplicateBlocked(editor, index) !== null) return null;
  const { state } = editor;
  let pos = 0;
  for (let i = 0; i < index; i++) pos += state.doc.child(i).nodeSize;
  const node = state.doc.child(index);
  const copy = copyOf(node, newId);
  const at = pos + node.nodeSize;
  const tr = state.tr.insert(at, copy);
  selectBlockAt(tr, at);
  editor.view.dispatch(oneUndoStep(tr).scrollIntoView());
  return newId;
}

function selectBlockAt(tr: Transaction, start: number): void {
  const node = tr.doc.nodeAt(start);
  if (node === null) return;
  if (!node.isTextblock && NodeSelection.isSelectable(node) && (node.isAtom || node.isLeaf)) tr.setSelection(NodeSelection.create(tr.doc, start));
  else tr.setSelection(Selection.near(tr.doc.resolve(Math.min(start + node.nodeSize - 1, tr.doc.content.size)), -1));
}

/**
 * Deletes the top-level block with this id (by its place when it has none). The cursor goes to the start of
 * the next block, or to the end of the one before when it was the last; the
 * only block of a page becomes an empty paragraph to type in. One transaction,
 * one undo step. False when the block is gone.
 */
/** Marks the block menu's delete, which asked first where it had to (a form with submissions): nothing more is said of it. */
export const ASKED_DELETE_META = "pageDocAskedDelete";

export function deleteBlock(editor: Editor, block: { id: string | null; index: number }): boolean {
  const at = block.id !== null ? topLevelById(editor, block.id) : block.index < editor.state.doc.childCount ? topLevelAt(editor, positionOf(editor, block.index)) : null;
  if (at === null) return false;
  const { state } = editor;
  const node = state.doc.child(at.index);
  const tr = state.tr;
  if (state.doc.childCount === 1) {
    const paragraph = state.schema.nodes.paragraph;
    if (paragraph === undefined) return false;
    tr.replaceWith(at.pos, at.pos + node.nodeSize, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, at.pos + 1));
  } else {
    tr.delete(at.pos, at.pos + node.nodeSize);
    if (at.index < tr.doc.childCount) {
      const next = tr.doc.nodeAt(at.pos);
      if (next !== null && !next.isTextblock && NodeSelection.isSelectable(next) && (next.isAtom || next.isLeaf)) tr.setSelection(NodeSelection.create(tr.doc, at.pos));
      else tr.setSelection(Selection.near(tr.doc.resolve(Math.min(at.pos + 1, tr.doc.content.size)), 1));
    } else {
      let before = 0;
      for (let i = 0; i < tr.doc.childCount - 1; i++) before += tr.doc.child(i).nodeSize;
      selectBlockAt(tr, before);
    }
  }
  editor.view.dispatch(oneUndoStep(tr).setMeta(ASKED_DELETE_META, true).scrollIntoView());
  return true;
}

function positionOf(editor: Editor, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += editor.state.doc.child(i).nodeSize;
  return pos;
}
