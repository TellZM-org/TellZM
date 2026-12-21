"use client";

/**
 * Table controls of the page editor (spec 079 T097): the second row of the
 * sticky toolbar (`FormatToolbar`), shown while the cursor is in a table of an
 * editable page. They act on the cell the cursor is in, never on the one under
 * the pointer, which crosses other rows on its way to them (fix round 1, C1):
 * add a row above or below and a column before or after, delete a row or a
 * column, move a row or a column by one, sort the rows by the column
 * (ascending or descending; the header row stays; numbers as numbers, empty
 * cells last), turn the header row on and off, delete the table.
 *
 * - Every action is one transaction and one undo step (`docHistory.ts`), and
 *   keeps the table's block id (`tableActions.ts`).
 * - An action that cannot keep a merged cell, or is not possible from here, is
 *   disabled (`aria-disabled`) and its reason is its accessible description.
 *   On a table whose rows have different lengths every action is (`UNEVEN`).
 * - Keyboard: Shift+F10 (or the context-menu key) in a cell moves to the
 *   controls, one tab stop with the arrow keys between them; Escape returns to
 *   the cell. The toolbar says so (`aria-keyshortcuts` and its description).
 *   Pointer, pen and touch presses keep the editor's selection.
 * - One line that scrolls sideways when narrow; it is in the toolbar, so it
 *   never covers the text.
 * - Right to left: the controls follow the table's direction, and "before"
 *   and "after" are the logical sides, which a right-to-left table shows on
 *   the right and the left.
 */
import { useCallback, useEffect, useId, useState } from "react";
import type { Editor } from "@tiptap/core";
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpZA,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  Columns3,
  PanelTop,
  Rows3,
  Trash2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { dispatchStep } from "./docHistory";
import { blockSide } from "./DragHandle";
import { keepSelection, useRovingToolbar } from "./rovingToolbar";
import { hasHeaderRow } from "./tableTransforms";
import { tableActionBlocked, tableActionTransaction, tableReorderOf, tableTargetAt } from "./tableActions";
import { applyLiveReorder, isLive } from "./liveMove";
import type { TableActionId, TableTarget } from "./tableActions";

type IconType = LucideIcon;

type ActionSpec = { id: TableActionId; label: string; icon: IconType; rtlIcon?: IconType; danger?: boolean; toggle?: boolean };

const ACTIONS: readonly ActionSpec[] = [
  { id: "addRowAbove", label: "Add row above", icon: BetweenHorizontalStart },
  { id: "addRowBelow", label: "Add row below", icon: BetweenHorizontalEnd },
  { id: "addColumnBefore", label: "Add column before", icon: BetweenVerticalStart, rtlIcon: BetweenVerticalEnd },
  { id: "addColumnAfter", label: "Add column after", icon: BetweenVerticalEnd, rtlIcon: BetweenVerticalStart },
  { id: "deleteRow", label: "Delete row", icon: Rows3, danger: true },
  { id: "deleteColumn", label: "Delete column", icon: Columns3, danger: true },
  { id: "moveRowUp", label: "Move row up", icon: ArrowUp },
  { id: "moveRowDown", label: "Move row down", icon: ArrowDown },
  { id: "moveColumnBefore", label: "Move column before", icon: ArrowLeft, rtlIcon: ArrowRight },
  { id: "moveColumnAfter", label: "Move column after", icon: ArrowRight, rtlIcon: ArrowLeft },
  { id: "sortAscending", label: "Sort ascending by this column", icon: ArrowDownAZ },
  { id: "sortDescending", label: "Sort descending by this column", icon: ArrowUpZA },
  { id: "toggleHeaderRow", label: "Header row", icon: PanelTop, toggle: true },
  { id: "deleteTable", label: "Delete table", icon: Trash2, danger: true },
];

/** The language rows are sorted in: the page's, as the document declares it. */
function pageLocale(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const lang = document.documentElement.lang;
  return lang === "" ? undefined : lang;
}

export type TableControlsProps = {
  editor: Editor;
  announce: (message: string) => void;
};

export const TABLE_CONTROLS_HELP = "Acts on the cell the cursor is in. Shift+F10 in a table cell moves here; the arrow keys move between controls; Escape goes back to the cell.";

export function TableControls({ editor, announce }: TableControlsProps) {
  const baseId = useId();
  const [, setRevision] = useState(0);

  useEffect(() => {
    const onChange = () => setRevision((value) => value + 1);
    editor.on("transaction", onChange);
    editor.on("focus", onChange);
    return () => {
      editor.off("transaction", onChange);
      editor.off("focus", onChange);
    };
  }, [editor]);

  // The cell the controls act on: the cursor's, found again when an action runs, so it acts on the document as it is then.
  const findTarget = useCallback((): TableTarget | null => {
    if (editor.isDestroyed) return null;
    return tableTargetAt(editor.state, editor.state.selection.from);
  }, [editor]);
  const target = findTarget();

  const node = target?.table ?? null;
  const rtl = node !== null && blockSide(node.attrs.dir, node.textContent) === "right";

  const backToCell = useCallback(() => {
    editor.view.focus();
  }, [editor]);
  const roving = useRovingToolbar(ACTIONS.length, rtl, backToCell);

  // Shift+F10 (or the context-menu key) in a table cell moves to the controls. Keys from inside an island stay the island's.
  const focusControls = roving.focus;
  useEffect(() => {
    const dom = editor.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target !== dom) return;
      const asked = (event.key === "F10" && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) || event.key === "ContextMenu";
      if (!asked || tableTargetAt(editor.state, editor.state.selection.from) === null) return;
      event.preventDefault();
      focusControls();
    };
    dom.addEventListener("keydown", onKeyDown);
    return () => dom.removeEventListener("keydown", onKeyDown);
  }, [editor, focusControls]);

  const run = useCallback(
    (action: TableActionId) => {
      const from = findTarget();
      if (from === null || tableActionBlocked(from, action) !== null) return;
      // Live: a move or a sort is made of the shared document's elements, never as a rewrite (C1).
      const reorder = isLive(editor.state) ? tableReorderOf(editor.state, from, action, pageLocale()) : null;
      if (reorder !== null && applyLiveReorder(editor.view, reorder.reorders, reorder.select)) return;
      const tr = tableActionTransaction(editor.state, from, action, pageLocale());
      if (tr === null) return;
      dispatchStep(editor, tr.scrollIntoView());
      if (action === "deleteTable") {
        announce("Table deleted.");
        editor.view.focus();
      }
    },
    [editor, announce, findTarget],
  );

  if (target === null) return null;
  const from = target;
  const header = hasHeaderRow(from.table);

  const helpId = `${baseId}-help`;

  return (
    <div
      ref={roving.ref}
      role="toolbar"
      aria-label="Table"
      aria-keyshortcuts="Shift+F10"
      aria-describedby={helpId}
      dir={rtl ? "rtl" : "ltr"}
      data-table-controls=""
      onKeyDown={roving.onKeyDown}
      className="flex items-center gap-0.5 overflow-x-auto border-t border-border px-2 py-1 [scrollbar-width:thin]"
    >
      <span id={helpId} className="sr-only">
        {TABLE_CONTROLS_HELP}
      </span>
      {ACTIONS.map((action, index) => {
        const reason = tableActionBlocked(from, action.id);
        const Icon = rtl && action.rtlIcon !== undefined ? action.rtlIcon : action.icon;
        const reasonId = `${baseId}-${action.id}-reason`;
        return (
          <span key={action.id} className="contents">
            {(index === 4 || index === 6 || index === 10 || index === 12) && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />}
            <button
              type="button"
              {...roving.itemProps(index)}
              aria-label={action.label}
              title={reason === null ? action.label : `${action.label}: ${reason}`}
              aria-disabled={reason === null ? undefined : true}
              aria-describedby={reason === null ? undefined : reasonId}
              aria-pressed={action.toggle === true ? header : undefined}
              onPointerDown={keepSelection}
              onMouseDown={keepSelection}
              onClick={() => {
                if (reason === null) run(action.id);
              }}
              className={`inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                reason !== null
                  ? "cursor-not-allowed text-text-muted/40"
                  : action.toggle === true && header
                    ? "bg-accent/20 text-accent"
                    : action.danger === true
                      ? "text-text-muted hover:bg-danger/10 hover:text-danger"
                      : "text-text-muted hover:bg-surface-2 hover:text-text"
              }`}
            >
              <Icon size={14} aria-hidden />
            </button>
            {reason !== null && (
              <span id={reasonId} className="sr-only">
                {reason}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}
