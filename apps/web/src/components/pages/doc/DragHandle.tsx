"use client";

/**
 * The gutter beside a top-level block of the page document (spec 079 T033):
 * a "+" control that opens the block menu for a new block after it, and a
 * handle that moves it.
 *
 * The gutter follows the block under the pointer, or else the block the
 * selection is in, and tracks it by id, so it stays with a block that moves.
 * The handle is a button: drag it with a mouse, or focus it and press
 * ArrowUp/ArrowDown to move the block one place; each move is announced
 * ("Moved block to position N of M."). Only top-level blocks move, the node
 * itself, so a block keeps its id; a dragged block lands between top-level
 * blocks, never inside one (`blockDrop.ts`). In a right-to-left block the gutter sits on
 * the right.
 *
 * A click on the handle, or Enter on it, opens the block menu (T099,
 * `BlockMenu.tsx`): Duplicate, Move up, Move down, Delete. A drag is never
 * taken for a click (the click a browser may send after a drag is ignored),
 * and while the menu is open the gutter stays with its block.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import { GripVertical, Plus } from "lucide-react";
import { deleteBlock, duplicateBlock, duplicateBlocked, moveBlock, topLevelAt, topLevelById } from "./blockCommands";
import { endHandleDrag, startHandleDrag } from "./blockDrop";
import { BlockMenu } from "./BlockMenu";
import type { BlockMenuEntry } from "./BlockMenu";
import { newBlockId } from "./extensions";

export type GutterTarget = { pos: number; index: number; side: "left" | "right"; top: number };

const RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LTR_CHAR = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/;

/** The side a block's line starts on: right for `dir="rtl"`, and for `auto` when its first strong letter is right-to-left. */
export function blockSide(dir: unknown, text: string): "left" | "right" {
  if (dir === "rtl") return "right";
  if (dir === "ltr") return "left";
  for (const ch of text) {
    if (RTL_CHAR.test(ch)) return "right";
    if (LTR_CHAR.test(ch)) return "left";
  }
  return "left";
}

/**
 * The block the gutter is beside: by id when it has one, else by index (the
 * empty-page placeholder). Once a block is known by its id only that id
 * counts: when it is gone there is no target, never the block now at its
 * place (fix round 2, N3).
 */
type Tracked = { id: string | null; index: number };

export const BLOCK_GONE = "This block is no longer there.";

function trackedTarget(editor: Editor, tracked: Tracked | null, container: HTMLElement | null): GutterTarget | null {
  if (tracked === null || editor.isDestroyed) return null;
  const at =
    tracked.id !== null
      ? topLevelById(editor, tracked.id)
      : tracked.index < editor.state.doc.childCount
        ? topLevelAt(editor, positionOfIndex(editor, tracked.index))
        : null;
  if (at === null) return null;
  const node = editor.state.doc.child(at.index);
  let top = 0;
  const dom = editor.view.nodeDOM(at.pos);
  if (dom instanceof HTMLElement && container !== null) {
    const box = dom.getBoundingClientRect();
    const frame = container.getBoundingClientRect();
    top = Math.max(0, box.top - frame.top);
  }
  return { pos: at.pos, index: at.index, side: blockSide(node.attrs.dir, node.textContent), top };
}

function positionOfIndex(editor: Editor, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += editor.state.doc.child(i).nodeSize;
  return pos;
}

function trackedAt(editor: Editor, pos: number): Tracked | null {
  const at = topLevelAt(editor, pos);
  if (at === null) return null;
  const id: unknown = editor.state.doc.child(at.index).attrs.blockId;
  return { id: typeof id === "string" && id !== "" ? id : null, index: at.index };
}

export type BlockGutterProps = {
  editor: Editor;
  container: HTMLElement | null;
  onAdd: (target: GutterTarget) => void;
  announce: (message: string) => void;
  /** Asked before a block is deleted from the menu; false keeps it (a form with submissions). Absent: never asks. */
  askBeforeDelete?: (block: PMNode) => Promise<boolean>;
};

export function BlockGutter({ editor, container, onAdd, announce, askBeforeDelete }: BlockGutterProps) {
  const [tracked, setTracked] = useState<Tracked | null>(() => trackedAt(editor, editor.state.selection.from));
  const [, setRevision] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
  /** Set by a drag of the handle: the click a browser may send after it is not a click. */
  const draggedRef = useRef(false);
  const handleRef = useRef<HTMLButtonElement>(null);
  const helpId = useId();
  /** The block as tracked now, for an entry that runs after the document changed (fix round 1, M6). */
  const trackedRef = useRef(tracked);
  trackedRef.current = tracked;
  /** Set while this gutter changes the document itself (a delete from the menu), so its own change is not taken for another's. */
  const ownChangeRef = useRef(false);
  const announceRef = useRef(announce);
  announceRef.current = announce;

  /** The block went while someone was acting on it (the menu, the handle's keys, a drag): nothing changes, it is said, the focus goes to the text. */
  /** Whether a pointer is down now (on a menu entry, say): its press moves the focus after anything said here. */
  const pressingRef = useRef(false);
  useEffect(() => {
    const down = () => {
      pressingRef.current = true;
    };
    const up = () => {
      pressingRef.current = false;
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
    };
  }, []);

  const blockGone = useCallback(() => {
    menuOpenRef.current = false;
    setMenuOpen(false);
    setTracked(trackedAt(editor, editor.state.selection.from));
    announceRef.current(BLOCK_GONE);
    editor.view.focus();
    if (!pressingRef.current) return;
    // The press goes on: the browser moves the focus to what was pressed, which is gone, so to nothing.
    // When the press ends the focus goes back to the text, unless it went somewhere (fix round 3, R2-4).
    const settle = () => {
      document.removeEventListener("pointerup", settle, true);
      document.removeEventListener("pointercancel", settle, true);
      window.setTimeout(() => {
        const active = document.activeElement;
        if (!editor.isDestroyed && (active === null || active === document.body)) editor.view.focus();
      }, 0);
    };
    document.addEventListener("pointerup", settle, true);
    document.addEventListener("pointercancel", settle, true);
  }, [editor]);

  useEffect(() => {
    const onSelection = () => {
      if (editor.view.hasFocus() && !menuOpenRef.current) setTracked(trackedAt(editor, editor.state.selection.from));
    };
    const onTransaction = () => {
      setRevision((value) => value + 1);
      const current = trackedRef.current;
      if (ownChangeRef.current || current === null || current.id === null || topLevelById(editor, current.id) !== null) return;
      // Its block went by another change. A drag in progress says so at its drop.
      const acting = menuOpenRef.current || (handleRef.current !== null && document.activeElement === handleRef.current);
      if (acting && !draggedRef.current) blockGone();
      else setTracked(trackedAt(editor, editor.state.selection.from));
    };
    editor.on("selectionUpdate", onSelection);
    editor.on("transaction", onTransaction);
    const dom = editor.view.dom;
    const onMove = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      let element: Element | null = target;
      while (element !== null && element.parentElement !== dom) element = element.parentElement;
      if (element === null || menuOpenRef.current) return;
      try {
        const pos = editor.view.posAtDOM(element, 0);
        setTracked(trackedAt(editor, pos));
      } catch {
        // Not a block of this document.
      }
    };
    dom.addEventListener("mousemove", onMove);
    return () => {
      editor.off("selectionUpdate", onSelection);
      editor.off("transaction", onTransaction);
      dom.removeEventListener("mousemove", onMove);
    };
  }, [editor, blockGone]);

  const target = trackedTarget(editor, tracked, container);

  const onHandleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      // Enter or Space after a drag is a press, not the click a browser may send after the drag.
      if (event.key === "Enter" || event.key === " ") draggedRef.current = false;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      // The block as it is now, by its id: the document may have changed since this rendered.
      const now = trackedTarget(editor, trackedRef.current, null);
      if (now === null) {
        if (trackedRef.current?.id != null) blockGone();
        return;
      }
      const moved = moveBlock(editor, now.index, event.key === "ArrowUp" ? -1 : 1);
      if (moved === null) {
        announce(event.key === "ArrowUp" ? "This block is already first." : "This block is already last.");
        return;
      }
      setTracked((current) => (current === null ? current : { id: current.id, index: moved.position - 1 }));
      announce(`Moved block to position ${moved.position} of ${moved.count}.`);
    },
    [editor, announce, blockGone],
  );

  const onDragStart = useCallback(
    (event: DragEvent<HTMLButtonElement>) => {
      if (target === null) return;
      const { view } = editor;
      const selection = NodeSelection.create(view.state.doc, target.pos);
      view.dispatch(view.state.tr.setSelection(selection));
      const slice = selection.content();
      const { dom, text } = view.serializeForClipboard(slice);
      event.dataTransfer.clearData();
      event.dataTransfer.setData("text/html", dom.innerHTML);
      event.dataTransfer.setData("text/plain", text);
      event.dataTransfer.effectAllowed = "move";
      const blockDom = view.nodeDOM(target.pos);
      if (blockDom instanceof HTMLElement) event.dataTransfer.setDragImage(blockDom, 0, 0);
      // ProseMirror's drop reads this: a move of this editor's own slice, which keeps the block's id.
      view.dragging = { slice, move: true };
      // It lands between top-level blocks, whatever is under the pointer (blockDrop.ts).
      startHandleDrag(view, target.pos, blockGone);
    },
    [editor, target, blockGone],
  );

  const onDragEnd = useCallback(() => {
    endHandleDrag(editor.view);
    // A click the browser sends right after the drag is still ignored; one after that is a click.
    window.setTimeout(() => {
      draggedRef.current = false;
    }, 0);
  }, [editor]);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    handleRef.current?.focus({ preventScroll: true });
  }, []);

  const choose = useCallback(
    async (entry: BlockMenuEntry["id"]) => {
      // The block the menu was opened on, found by its id now: the document may have changed since.
      const now = trackedTarget(editor, trackedRef.current, null);
      if (now === null) {
        blockGone();
        return;
      }
      const block = editor.state.doc.child(now.index);
      const id: unknown = block.attrs.blockId;
      const ref = { id: typeof id === "string" && id !== "" ? id : null, index: now.index };
      if (entry === "moveUp" || entry === "moveDown") {
        setMenuOpen(false);
        const moved = moveBlock(editor, now.index, entry === "moveUp" ? -1 : 1);
        handleRef.current?.focus({ preventScroll: true });
        if (moved === null) return;
        setTracked((current) => (current === null ? current : { id: current.id, index: moved.position - 1 }));
        announce(`Moved block to position ${moved.position} of ${moved.count}.`);
        return;
      }
      if (entry === "duplicate") {
        setMenuOpen(false);
        const copy = duplicateBlock(editor, now.index, newBlockId());
        if (copy === null) {
          handleRef.current?.focus({ preventScroll: true });
          return;
        }
        setTracked({ id: copy, index: now.index + 1 });
        editor.view.focus();
        announce("Block duplicated.");
        return;
      }
      setMenuOpen(false);
      if (askBeforeDelete !== undefined && !(await askBeforeDelete(block))) {
        handleRef.current?.focus({ preventScroll: true });
        return;
      }
      // While the question was out the page may have stopped being editable, or the block gone: then nothing is deleted.
      // It is deleted by its id, wherever it is now; a block without one only if the same node is still at its place.
      if (editor.isDestroyed || !editor.isEditable) return;
      if (ref.id === null && editor.state.doc.maybeChild(ref.index) !== block) return;
      if (ref.id !== null && topLevelById(editor, ref.id) === null) {
        blockGone();
        return;
      }
      ownChangeRef.current = true;
      try {
        if (!deleteBlock(editor, ref)) return;
      } finally {
        ownChangeRef.current = false;
      }
      setTracked(trackedAt(editor, editor.state.selection.from));
      editor.view.focus();
      announce("Block deleted.");
    },
    [editor, announce, askBeforeDelete, blockGone],
  );

  if (target === null) return null;
  const entries: BlockMenuEntry[] = [];
  if (menuOpen) {
    if (duplicateBlocked(editor, target.index) === null) entries.push({ id: "duplicate", label: "Duplicate", blocked: null });
    entries.push(
      { id: "moveUp", label: "Move up", blocked: target.index === 0 ? "This block is already first." : null },
      { id: "moveDown", label: "Move down", blocked: target.index >= editor.state.doc.childCount - 1 ? "This block is already last." : null },
      { id: "delete", label: "Delete", blocked: null },
    );
  }
  return (
    <div
      data-block-gutter=""
      data-side={target.side}
      style={{ top: target.top }}
      className={`absolute z-10 flex items-center gap-0.5 [@media(pointer:coarse)]:flex-col [@media(pointer:coarse)]:gap-0 ${target.side === "right" ? "right-0 flex-row-reverse" : "left-0"}`}
    >
      <button
        type="button"
        aria-label="Add a block below"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onAdd(target)}
        className="inline-flex items-center justify-center p-1 rounded [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-text-muted hover:bg-surface-2 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Plus size={14} aria-hidden />
      </button>
      <button
        ref={handleRef}
        type="button"
        data-drag-handle=""
        draggable
        aria-label="Move block"
        aria-describedby={helpId}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onKeyDown={onHandleKeyDown}
        onPointerDown={() => {
          draggedRef.current = false;
        }}
        onMouseDown={(event) => {
          // The editor keeps its selection (the block the menu acts on); a drag still starts.
          if (event.detail > 1) event.preventDefault();
        }}
        onClick={() => {
          if (draggedRef.current) {
            draggedRef.current = false;
            return;
          }
          setMenuOpen((open) => !open);
        }}
        onDragStart={(event) => {
          draggedRef.current = true;
          setMenuOpen(false);
          onDragStart(event);
        }}
        onDragEnd={onDragEnd}
        className="inline-flex items-center justify-center p-1 rounded [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-text-muted cursor-grab hover:bg-surface-2 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <GripVertical size={14} aria-hidden />
      </button>
      <span id={helpId} className="sr-only">
        Drag to move, or press the up and down arrow keys. Press Enter for more actions.
      </span>
      {menuOpen && <BlockMenu entries={entries} side={target.side} anchor={handleRef} onChoose={(entry) => void choose(entry)} onClose={closeMenu} />}
    </div>
  );
}
