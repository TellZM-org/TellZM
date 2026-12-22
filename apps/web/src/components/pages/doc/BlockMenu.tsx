"use client";

/**
 * The block menu on the handle (spec 079 T099): Duplicate, Move up, Move down
 * and Delete for the top-level block beside the gutter.
 *
 * - Opened by a click on the handle or Enter (or Space) on it; focus goes to
 *   the first entry, the arrow keys, Home and End move between entries,
 *   Escape or Tab closes it and returns focus to the handle.
 * - An entry that cannot act here stays in the menu, focusable, with
 *   `aria-disabled` and its reason as its description; Duplicate is left out
 *   for a block it cannot copy (an opaque block, a block holding a nested
 *   island).
 * - Every entry is one transaction and one undo step (`blockCommands.ts`).
 * - Delete of a block that holds people's data (a form with submissions, or
 *   whose submissions cannot be counted) asks first (`askBeforeDelete`).
 */
import { useCallback, useEffect, useId, useRef } from "react";
import type { KeyboardEvent, RefObject } from "react";
import { Copy, MoveDown, MoveUp, Trash2 } from "lucide-react";

export type BlockMenuEntry = {
  id: "duplicate" | "moveUp" | "moveDown" | "delete";
  label: string;
  /** Why it cannot act here, or null. */
  blocked: string | null;
};

export type BlockMenuProps = {
  entries: BlockMenuEntry[];
  side: "left" | "right";
  onChoose: (id: BlockMenuEntry["id"]) => void;
  /** Closes the menu; focus goes back to the handle. */
  onClose: () => void;
  /** The control that opens it: a press there is that control's (its click closes the menu), not a press outside. */
  anchor?: RefObject<HTMLElement | null>;
};

const ICONS = { duplicate: Copy, moveUp: MoveUp, moveDown: MoveDown, delete: Trash2 } as const;

export function BlockMenu({ entries, side, onChoose, onClose, anchor }: BlockMenuProps) {
  const baseId = useId();
  const ref = useRef<HTMLDivElement>(null);

  const items = useCallback((): HTMLElement[] => Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []), []);

  useEffect(() => {
    items()[0]?.focus({ preventScroll: true });
  }, [items]);

  // A press outside closes it.
  useEffect(() => {
    const onDown = (event: PointerEvent | MouseEvent) => {
      const menu = ref.current;
      if (menu === null || !(event.target instanceof Node) || menu.contains(event.target)) return;
      if (anchor?.current?.contains(event.target) === true) return;
      onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [onClose, anchor]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const at = list.findIndex((item) => item === event.target);
    const focusAt = (index: number) => list[((index % list.length) + list.length) % list.length]?.focus();
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusAt(at + 1);
        return;
      case "ArrowUp":
        event.preventDefault();
        focusAt(at - 1);
        return;
      case "Home":
        event.preventDefault();
        focusAt(0);
        return;
      case "End":
        event.preventDefault();
        focusAt(list.length - 1);
        return;
      case "Escape":
      case "Tab":
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      default:
    }
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Block actions"
      aria-orientation="vertical"
      onKeyDown={onKeyDown}
      className={`absolute top-full z-40 mt-1 min-w-44 rounded-md border border-border bg-surface py-1 shadow-lg ${side === "right" ? "right-0" : "left-0"}`}
    >
      {entries.map((entry) => {
        const Icon = ICONS[entry.id];
        const reasonId = `${baseId}-${entry.id}`;
        return (
          <div key={entry.id}>
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={entry.blocked === null ? undefined : true}
              aria-describedby={entry.blocked === null ? undefined : reasonId}
              onClick={() => {
                if (entry.blocked === null) onChoose(entry.id);
              }}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-start text-sm min-h-8 [@media(pointer:coarse)]:min-h-11 focus-visible:outline-none focus:bg-surface-2 ${
                entry.blocked !== null ? "cursor-not-allowed text-text-muted/50" : entry.id === "delete" ? "text-danger hover:bg-danger/10" : "text-text hover:bg-surface-2"
              }`}
            >
              <Icon size={14} aria-hidden />
              {entry.label}
            </button>
            {entry.blocked !== null && (
              <span id={reasonId} className="sr-only">
                {entry.blocked}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
