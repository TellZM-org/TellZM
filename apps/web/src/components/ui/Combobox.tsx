"use client";

/**
 * A searchable picker that follows the WAI-ARIA combobox pattern (spec 080 T045,
 * R15). The input has `role="combobox"` and names its listbox with
 * `aria-controls`; `aria-activedescendant` names the option the arrow keys
 * reach, so a screen reader announces it while the focus stays in the input.
 * The list is a Radix popover: it is portalled and dismissed the usual way.
 *
 * Keys: ArrowDown opens the list, or moves down; ArrowUp moves up; Enter chooses
 * the active option; Escape closes the list and returns focus to the input; Tab
 * closes it. Home and End are left to the text caret. A single picker closes
 * when it chooses; a multiple picker stays open and each choice toggles.
 *
 * Options come from `options` (filtered by the typed text) or from `loadOptions`
 * (called with the typed text after a 200 ms pause, through React Query, so the
 * loading, error and empty states come from the query and Retry refetches it).
 * While a new query loads, the previous list stays on screen.
 */
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import * as Popover from "@radix-ui/react-popover";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { qk } from "../../lib/queryKeys";

export type ComboboxOption = { value: string; label: string; sub?: string };

type ComboboxBase = {
  label: string;
  /** Show the label above the input. Otherwise the label is only the input's accessible name. */
  labelVisible?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /** Shown when the list has nothing to offer. */
  emptyText?: string;
  /** Shown in place of the list when loading the options fails. */
  errorText?: string;
  /**
   * Identifies what `loadOptions` depends on (for example the project id). A new
   * value starts a new query, so options from another scope never show up.
   */
  queryScope?: string;
};

type StaticSource = { options: ComboboxOption[]; loadOptions?: never };
type AsyncSource = { loadOptions: (query: string) => Promise<ComboboxOption[]>; options?: never };

type SingleSelection = {
  multiple?: false;
  value: string | null;
  onChange: (value: string | null) => void;
  /** Shows a clear button while a value is chosen; clearing calls `onChange(null)`. */
  clearable?: boolean;
  /** The label of the saved value, shown until the options have loaded (or when they never list it). */
  selectedLabel?: string;
};
type MultipleSelection = { multiple: true; value: string[]; onChange: (value: string[]) => void };

export type ComboboxProps = ComboboxBase & (StaticSource | AsyncSource) & (SingleSelection | MultipleSelection);

const DEBOUNCE_MS = 200;

export function Combobox(props: ComboboxProps) {
  const { label, labelVisible = false, placeholder, disabled = false, queryScope } = props;
  const emptyText = props.emptyText ?? "No matches";
  const errorText = props.errorText ?? "Could not load options.";
  const { options, loadOptions } = props;

  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const inputRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  // Set by a keyboard close, so the popover hands focus back to the input. A pointer close keeps the focus where the user put it.
  const returnFocus = useRef(false);
  // The pending debounce, so a close can cancel it.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [open, setOpen] = useState(false);
  // The text the user typed; null while the input shows the chosen label.
  const [typed, setTyped] = useState<string | null>(null);
  // The debounced text an async source is asked for.
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Labels of values chosen so far, so a chip or the input can show them when the source no longer holds them.
  const [chosenLabels, setChosenLabels] = useState<Record<string, string>>({});

  useEffect(() => {
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const cancelQuery = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };

  const scheduleQuery = (text: string) => {
    cancelQuery();
    timer.current = setTimeout(() => {
      timer.current = null;
      setQuery(text);
    }, DEBOUNCE_MS);
  };

  const asyncOptions = useQuery({
    queryKey: qk.comboboxOptions(`${baseId}:${queryScope ?? ""}`, query),
    queryFn: async () => (loadOptions ? loadOptions(query) : []),
    enabled: open && loadOptions !== undefined,
    // Fail at once into the error state; the user retries on purpose.
    retry: false,
    // Keep the previous list on screen while a new query loads, so the active option stays.
    placeholderData: keepPreviousData,
  });

  const items: ComboboxOption[] =
    loadOptions !== undefined
      ? (asyncOptions.data ?? [])
      : filterOptions(options ?? [], typed ?? "");

  const activeIndex = items.length === 0 ? -1 : Math.min(active, items.length - 1);

  const selected: string[] = props.multiple === true ? props.value : props.value === null ? [] : [props.value];
  const [firstSelected] = selected;
  const pool: ComboboxOption[] = [...(options ?? []), ...(asyncOptions.data ?? [])];
  const labelOf = (value: string): string => {
    const known = chosenLabels[value];
    if (known !== undefined) return known;
    const listed = pool.find((o) => o.value === value);
    if (listed !== undefined) return listed.label;
    if (props.multiple !== true && props.value === value && props.selectedLabel !== undefined) return props.selectedLabel;
    return value;
  };
  const inputValue = typed ?? (props.multiple !== true && firstSelected !== undefined ? labelOf(firstSelected) : "");

  const loading = loadOptions !== undefined && asyncOptions.isLoading;
  const failed = loadOptions !== undefined && asyncOptions.isError;

  const openList = () => {
    if (disabled || open) return;
    setOpen(true);
    setActive(0);
  };

  const close = (refocus: boolean) => {
    cancelQuery();
    returnFocus.current = refocus;
    setOpen(false);
    setTyped(null);
    setQuery("");
    // Focus now, not after the popover unmounts: the element that had it may be the one going away.
    if (refocus) inputRef.current?.focus();
  };

  const toggle = (option: ComboboxOption) => {
    setChosenLabels((known) => ({ ...known, [option.value]: option.label }));
    if (props.multiple === true) {
      const next = props.value.includes(option.value)
        ? props.value.filter((value) => value !== option.value)
        : [...props.value, option.value];
      props.onChange(next);
    } else {
      props.onChange(option.value);
      close(true);
    }
  };

  const removeChip = (value: string) => {
    if (props.multiple === true) props.onChange(props.value.filter((chosen) => chosen !== value));
  };

  const clear = () => {
    if (props.multiple === true) return;
    cancelQuery();
    setTyped(null);
    setQuery("");
    setOpen(false);
    props.onChange(null);
    inputRef.current?.focus();
  };

  const move = (delta: number) => {
    if (items.length === 0) return;
    setActive((((activeIndex + delta) % items.length) + items.length) % items.length);
  };

  // Keep the active option on screen as the arrow keys move it.
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const element = document.getElementById(`${baseId}-option-${activeIndex}`);
    if (element && typeof element.scrollIntoView === "function") element.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, baseId]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (!open) openList();
        else move(1);
        return;
      case "ArrowUp":
        event.preventDefault();
        if (!open) openList();
        else move(-1);
        return;
      case "Enter": {
        const option = activeIndex >= 0 ? items[activeIndex] : undefined;
        if (!open || option === undefined) return;
        event.preventDefault();
        toggle(option);
        return;
      }
      case "Escape":
        if (!open) return;
        event.preventDefault();
        // Stop the Escape here, so an enclosing dialog stays open.
        event.stopPropagation();
        close(true);
        return;
      case "Tab":
        // Tab moves on: the list closes, the focus is not kept.
        if (open) close(false);
        return;
      default:
    }
  };

  const isInsideAnchor = (target: EventTarget | null): boolean =>
    target instanceof Node && anchorRef.current?.contains(target) === true;

  const showClear = props.multiple !== true && props.clearable === true && props.value !== null && !disabled;

  return (
    <Popover.Root
      open={open && !disabled}
      onOpenChange={(next) => {
        if (next) openList();
        else close(false);
      }}
    >
      <div className="flex flex-col gap-1">
        {labelVisible && (
          <label htmlFor={inputId} className="text-xs font-medium text-text-muted">
            {label}
          </label>
        )}
        <Popover.Anchor asChild>
          <div
            ref={anchorRef}
            className="flex flex-wrap items-center gap-1 rounded-md border border-border bg-bg px-2 py-1 focus-within:ring-2 focus-within:ring-accent"
          >
            {props.multiple === true &&
              props.value.map((value) => (
                <span key={value} className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 text-xs text-text">
                  {labelOf(value)}
                  <button
                    type="button"
                    aria-label={`Remove ${labelOf(value)}`}
                    disabled={disabled}
                    onClick={() => removeChip(value)}
                    className="rounded px-0.5 text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    ×
                  </button>
                </span>
              ))}
            <input
              id={inputId}
              ref={inputRef}
              type="text"
              role="combobox"
              aria-label={labelVisible ? undefined : label}
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
              disabled={disabled}
              value={inputValue}
              placeholder={placeholder}
              onChange={(event) => {
                const text = event.target.value;
                setTyped(text);
                setActive(0);
                setOpen(true);
                scheduleQuery(text);
              }}
              onClick={() => openList()}
              onKeyDown={onKeyDown}
              className="min-w-[8rem] flex-1 bg-transparent py-0.5 text-sm text-text outline-none placeholder:text-text-muted disabled:cursor-not-allowed"
            />
            {showClear && (
              <button
                type="button"
                aria-label={`Clear ${label}`}
                onClick={clear}
                className="rounded px-1 text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
              >
                ×
              </button>
            )}
          </div>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            aria-label={`${label} options`}
            align="start"
            sideOffset={4}
            className="z-50 max-h-80 w-72 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-xl"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (returnFocus.current) {
                returnFocus.current = false;
                inputRef.current?.focus();
              }
            }}
            onEscapeKeyDown={(event) => {
              // Escape from anywhere in the popover (the input, an option, Retry) closes it and returns focus to the input.
              event.preventDefault();
              close(true);
            }}
            onPointerDownOutside={(event) => {
              // A click on the input or a chip is not a dismissal.
              if (isInsideAnchor(event.target)) event.preventDefault();
            }}
            onFocusOutside={(event) => {
              if (isInsideAnchor(event.target)) event.preventDefault();
            }}
          >
            <ul
              id={listId}
              role="listbox"
              aria-label={label}
              aria-multiselectable={props.multiple === true ? true : undefined}
            >
              {items.map((option, index) => {
                const chosen = selected.includes(option.value);
                return (
                  <li
                    key={option.value}
                    id={optionId(index)}
                    role="option"
                    aria-selected={chosen}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => toggle(option)}
                    className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-text ${index === activeIndex ? "bg-accent/10" : ""}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{option.label}</span>
                      {option.sub && <span className="block truncate text-xs text-text-muted">{option.sub}</span>}
                    </span>
                    {chosen && <Check size={14} aria-hidden className="text-accent" />}
                  </li>
                );
              })}
            </ul>
            {failed && (
              <div className="px-2 py-2 text-xs text-danger">
                <p>{errorText}</p>
                <button
                  type="button"
                  onClick={() => void asyncOptions.refetch()}
                  className="mt-1 rounded border border-border px-2 py-0.5 text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Retry
                </button>
              </div>
            )}
            {!failed && loading && <p role="status" className="px-2 py-2 text-xs text-text-muted">Loading…</p>}
            {!failed && !loading && items.length === 0 && (
              <p role="status" className="px-2 py-2 text-xs text-text-muted">
                {emptyText}
              </p>
            )}
          </Popover.Content>
        </Popover.Portal>
      </div>
    </Popover.Root>
  );
}

function filterOptions(all: ComboboxOption[], typed: string): ComboboxOption[] {
  const needle = typed.trim().toLowerCase();
  if (needle === "") return all;
  return all.filter(
    (option) => option.label.toLowerCase().includes(needle) || (option.sub ?? "").toLowerCase().includes(needle),
  );
}
