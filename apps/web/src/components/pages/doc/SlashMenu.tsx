"use client";

/**
 * The block menu of the page document (spec 079 T033): opened by "/" in an
 * empty text block or by the "+" control beside a block. Inside another block
 * it offers only what fits there (`allowed`).
 *
 * It is a combobox: the keyboard stays in its filter field, ArrowUp/ArrowDown
 * (and Home/End) move the active option, Enter chooses it and Escape closes the
 * menu. A screen reader hears the active option (`aria-activedescendant`) and
 * how many entries match. It offers the entries of `BlockCommandMenu`.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { BLOCK_ITEMS, GROUPS } from "../BlockCommandMenu";
import type { BlockTypeItem } from "../BlockCommandMenu";

export type SlashMenuProps = {
  /** Distance from the top of the editor area, in pixels. */
  top: number;
  /** The side of the block the menu sits on: the start of the line (right in a right-to-left block). */
  side: "left" | "right";
  /** The block types offered; null offers every entry. */
  allowed?: ReadonlySet<string> | null;
  onChoose: (type: string) => void;
  /** Escape: `typed` is what the filter held. */
  onCancel: (typed: string) => void;
  /** A click outside the menu. */
  onDismiss: () => void;
};

function matching(query: string, allowed: ReadonlySet<string> | null): BlockTypeItem[] {
  const q = query.trim().toLowerCase();
  const offered = allowed === null ? BLOCK_ITEMS : BLOCK_ITEMS.filter((item) => allowed.has(item.type));
  const items = q === "" ? offered : offered.filter((item) => item.label.toLowerCase().includes(q) || item.description.toLowerCase().includes(q) || item.type.toLowerCase().includes(q));
  // Grouped as the menu shows them, so the arrow keys follow the visible order.
  return GROUPS.flatMap((group) => items.filter((item) => item.group === group));
}

export function SlashMenu({ top, side, allowed = null, onChoose, onCancel, onDismiss }: SlashMenuProps) {
  const baseId = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const items = useMemo(() => matching(query, allowed), [query, allowed]);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (rootRef.current !== null && event.target instanceof Node && !rootRef.current.contains(event.target)) onDismiss();
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [onDismiss]);

  const activeIndex = items.length === 0 ? -1 : Math.min(active, items.length - 1);
  const optionId = (index: number) => `${baseId}-option-${index}`;

  useEffect(() => {
    if (activeIndex < 0) return;
    const option = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    if (option !== null && option !== undefined && typeof option.scrollIntoView === "function") option.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (items.length > 0) setActive((activeIndex + 1) % items.length);
        return;
      case "ArrowUp":
        event.preventDefault();
        if (items.length > 0) setActive((activeIndex - 1 + items.length) % items.length);
        return;
      case "Home":
        event.preventDefault();
        setActive(0);
        return;
      case "End":
        event.preventDefault();
        setActive(Math.max(0, items.length - 1));
        return;
      case "Enter": {
        event.preventDefault();
        const item = items[activeIndex];
        if (item !== undefined) onChoose(item.type);
        return;
      }
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        onCancel(query);
        return;
      default:
    }
  };

  const listId = `${baseId}-list`;
  return (
    <div
      ref={rootRef}
      data-slash-menu=""
      data-side={side}
      style={{ top }}
      className={`absolute z-50 w-72 rounded-lg border border-border bg-surface shadow-xl ${side === "right" ? "right-0" : "left-10"}`}
    >
      <div className="p-2 border-b border-border">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Insert a block"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Filter blocks…"
          className="w-full bg-bg border border-border rounded px-2 py-1 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
      </div>
      <ul ref={listRef} id={listId} role="listbox" aria-label="Blocks" className="max-h-72 overflow-y-auto py-1">
        {items.map((item, index) => {
          const Icon = item.icon;
          const descriptionId = `${optionId(index)}-description`;
          return (
            <li
              key={item.type}
              id={optionId(index)}
              data-index={index}
              role="option"
              aria-selected={index === activeIndex}
              aria-label={item.label}
              aria-describedby={descriptionId}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => onChoose(item.type)}
              className={`flex items-center gap-3 px-3 py-1.5 cursor-pointer ${index === activeIndex ? "bg-accent/10" : ""}`}
            >
              <span className="w-7 h-7 rounded bg-surface-2 border border-border flex items-center justify-center flex-shrink-0" aria-hidden>
                <Icon size={14} className="text-text-muted" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm text-text">{item.label}</span>
                <span id={descriptionId} className="block text-xs text-text-muted truncate">
                  {item.description}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <p role="status" aria-live="polite" className="sr-only">
        {items.length === 0 ? "No blocks match." : `${items.length} blocks.`}
      </p>
      {items.length === 0 && <p className="px-3 py-2 text-xs text-text-muted">No blocks match.</p>}
    </div>
  );
}
