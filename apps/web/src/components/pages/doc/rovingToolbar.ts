"use client";

/**
 * A toolbar that is one tab stop (WAI-ARIA toolbar pattern), for the page
 * editor's formatting toolbar and table controls.
 *
 * Exactly one item has `tabindex="0"`: the last one focused. ArrowRight and
 * ArrowLeft move to the next and previous item in reading order (in a
 * right-to-left toolbar ArrowLeft is next), wrapping at the ends; Home and End
 * go to the first and last. Disabled items stay focusable (`aria-disabled`),
 * so their reason can be read. Escape is the owner's (`onEscape`).
 */
import { useCallback, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

export type RovingToolbar = {
  ref: React.RefObject<HTMLDivElement | null>;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  /** Props of the item at `index` (its place among the toolbar's items). */
  itemProps: (index: number) => { "data-toolbar-item": ""; tabIndex: number; onFocus: () => void };
  /** Moves focus to the item that holds the tab stop. */
  focus: () => void;
};

export function useRovingToolbar(count: number, rtl: boolean, onEscape?: () => void): RovingToolbar {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const current = Math.max(0, Math.min(active, count - 1));

  const items = useCallback((): HTMLElement[] => Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-toolbar-item]") ?? []), []);

  const focusAt = useCallback(
    (index: number) => {
      const list = items();
      if (list.length === 0) return;
      const next = ((index % list.length) + list.length) % list.length;
      setActive(next);
      list[next]?.focus();
    },
    [items],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const list = items();
      const at = list.findIndex((item) => item === event.target);
      if (at < 0) return;
      switch (event.key) {
        case "ArrowRight":
        case "ArrowLeft": {
          event.preventDefault();
          const forward = (event.key === "ArrowRight") !== rtl;
          focusAt(at + (forward ? 1 : -1));
          return;
        }
        case "Home":
          event.preventDefault();
          focusAt(0);
          return;
        case "End":
          event.preventDefault();
          focusAt(list.length - 1);
          return;
        case "Escape":
          if (onEscape === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          onEscape();
          return;
        default:
      }
    },
    [items, focusAt, rtl, onEscape],
  );

  const itemProps = useCallback(
    (index: number) => ({ "data-toolbar-item": "" as const, tabIndex: index === current ? 0 : -1, onFocus: () => setActive(index) }),
    [current],
  );

  const focus = useCallback(() => focusAt(current), [focusAt, current]);

  return { ref, onKeyDown, itemProps, focus };
}

/** Keeps the editor's focus and selection when a control is pressed with a mouse, a pen or a finger. */
export function keepSelection(event: { preventDefault: () => void }): void {
  event.preventDefault();
}
