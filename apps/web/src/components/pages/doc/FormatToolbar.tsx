"use client";

/**
 * The formatting toolbar of the page editor (spec 079 T098), fixed above the
 * editor for people who can edit (the page editor renders it only then):
 * bold, italic, strike, code, link, heading levels 1–4, bullet, numbered and
 * check lists, quote, code block, divider, undo and redo.
 *
 * - It shows what is active at the cursor (`aria-pressed`) and disables what
 *   the place does not allow: what the schema refuses there (the editor's
 *   `can()`), and the page's own rules — in a table cell only text, headings
 *   and lists; nothing that would wrap, nest or replace an island or columns
 *   (they are top-level blocks only).
 * - Pressed with a mouse, a pen or a finger it keeps the editor's focus and
 *   selection (`pointerdown` and `mousedown`). It is one tab stop: Alt+F10 in
 *   the editor moves to it, the arrow keys move between buttons, Enter or
 *   Space presses one (the selection is still the editor's), Escape returns.
 * - Undo and redo are the editor's `undo` and `redo` commands
 *   (`docHistory.ts`), so another history replaces them by registering its own.
 * - A change of block type keeps the block's id (`keepBlockIds`).
 * - The link asks for its address in the page, never with `window.prompt`; it
 *   edits and removes an existing link; a bare host becomes `https://…`; an
 *   address `isLinkHref` refuses is shown with the reason and changes nothing.
 * - While the focus is inside an island (a form field, a settings panel) it
 *   does nothing and shows itself disabled; the island's own keys stay its own.
 * - It is laid out in the direction of the block at the cursor; on a narrow
 *   screen it scrolls sideways and never covers the text.
 * - Its second row (`children`: the table controls) shows while the cursor is
 *   in a table. When a row appears or goes, the page scrolls by the change, so
 *   the text under the pointer stays where it was (fix round 1, I1).
 * - The shortcuts are told: the toolbar's description names Alt+F10, and each
 *   button's title and `aria-keyshortcuts` its own keys.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { isLinkHref } from "@axon/page-doc";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Undo2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { blockSide } from "./DragHandle";
import { canRedo, canUndo, oneUndoStep } from "./docHistory";
import { keepSelection, useRovingToolbar } from "./rovingToolbar";

type IconType = LucideIcon;

// ─── Links ────────────────────────────────────────────────────────────────────

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** A host name with a dot (letters of any script), an optional port, and a path, query or fragment after it. */
const BARE_HOST = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]{2,}(?::\d{1,5})?(?:[/?#]\S*)?$/u;

export const LINK_REFUSED = "This address cannot be a link. Use one that starts with https://, http://, mailto:, tel:, / or #.";

/** What the link control stores for a typed address: a bare host gets `https://`; anything `isLinkHref` refuses is an error. */
export function linkTarget(typed: string): { href: string } | { error: string } {
  const value = typed.trim();
  if (value === "") return { error: "Type an address." };
  const href = BARE_HOST.test(value) ? `https://${value}` : !HAS_SCHEME.test(value) && /^[^\s/#.]+@[^\s@]+\.[^\s@]+$/.test(value) ? `mailto:${value}` : value;
  if (!isLinkHref(href)) return { error: LINK_REFUSED };
  return { href };
}

// ─── The place ────────────────────────────────────────────────────────────────

/** Block types that are top-level blocks only: nothing may wrap, nest or replace them from here. */
const TOP_LEVEL_ONLY: ReadonlySet<string> = new Set(["island", "columnList"]);

function inTableCell(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const name = $from.node(depth).type.name;
    if (name === "tableCell" || name === "tableHeader") return true;
  }
  return false;
}

/** Whether a mark of this name may go on the selection: some text block it reaches allows the mark (none does in a code block). */
function markAllowed(state: EditorState, name: string): boolean {
  const type = state.schema.marks[name];
  if (type === undefined) return false;
  const { $from, from, to, empty } = state.selection;
  if (empty) return $from.parent.type.allowsMarkType(type);
  let allowed = false;
  state.doc.nodesBetween(from, to, (node) => {
    if (allowed) return false;
    if (node.isTextblock && node.type.allowsMarkType(type)) allowed = true;
    return !allowed;
  });
  return allowed;
}

/** Whether the selection is, holds or touches a block that only the page's top level may hold. */
function touchesTopLevelOnly(state: EditorState): boolean {
  const { selection } = state;
  if (selection instanceof NodeSelection) return true;
  let found = false;
  state.doc.nodesBetween(selection.from, selection.to, (node) => {
    if (found) return false;
    if (TOP_LEVEL_ONLY.has(node.type.name)) found = true;
    return !found;
  });
  return found;
}

/** The ids of the top-level blocks the range touches, in order. */
function topLevelIdsIn(doc: PMNode, from: number, to: number): string[] {
  const ids: string[] = [];
  doc.forEach((node, pos) => {
    const end = pos + node.nodeSize;
    if (end < from || pos > to) return;
    const id: unknown = node.attrs.blockId;
    if (typeof id === "string" && id !== "") ids.push(id);
  });
  return ids;
}

/**
 * A change of block type keeps the block's id: a paragraph that becomes a
 * list or a quote (a new top-level node around it), or a list lifted back
 * into paragraphs. Ids of the touched blocks that left the top level go, in
 * order, to the top-level nodes without an id that took their place.
 */
export function keepBlockIds(before: EditorState, tr: Transaction): Transaction {
  const { from, to } = before.selection;
  const gone = topLevelIdsIn(before.doc, from, to);
  if (gone.length === 0) return tr;
  const present = new Set<string>();
  tr.doc.forEach((node) => {
    const id: unknown = node.attrs.blockId;
    if (typeof id === "string") present.add(id);
  });
  const lost = gone.filter((id) => !present.has(id));
  if (lost.length === 0) return tr;
  const mappedFrom = tr.mapping.map(from, -1);
  const mappedTo = tr.mapping.map(to, 1);
  const targets: number[] = [];
  tr.doc.forEach((node, pos) => {
    const end = pos + node.nodeSize;
    if (end < mappedFrom || pos > mappedTo) return;
    const id: unknown = node.attrs.blockId;
    if ((typeof id !== "string" || id === "") && "blockId" in node.attrs) targets.push(pos);
  });
  targets.slice(0, lost.length).forEach((pos, i) => tr.setNodeAttribute(pos, "blockId", lost[i]));
  return tr;
}

// ─── Commands ─────────────────────────────────────────────────────────────────

type Place = { island: boolean; cell: boolean; topOnly: boolean };

type ButtonSpec = {
  name: string;
  icon: IconType;
  /** The editor's own keys for it, as `aria-keyshortcuts` writes them with "Mod" for Control or Command. */
  keys?: string;
  /** Whether it shows as pressed (a toggle); absent for plain actions. */
  active?: (editor: Editor) => boolean;
  allowed: (editor: Editor, place: Place) => boolean;
  /** Runs the command as one transaction (through Tiptap's chain). */
  run: (editor: Editor) => void;
};

/** Runs a block-type change as one undo step that keeps the block's id. */
function blockChange(editor: Editor, command: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>): void {
  const before = editor.state;
  command(editor.chain())
    .command(({ tr }) => {
      keepBlockIds(before, tr);
      oneUndoStep(tr);
      return true;
    })
    .run();
}

function markChange(editor: Editor, command: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>): void {
  command(editor.chain())
    .command(({ tr }) => {
      oneUndoStep(tr);
      return true;
    })
    .run();
}

const textBlock = (place: Place) => !place.topOnly;
const outsideCell = (place: Place) => !place.topOnly && !place.cell;

function heading(level: 1 | 2 | 3 | 4, icon: IconType): ButtonSpec {
  return {
    name: `Heading ${level}`,
    icon,
    keys: `Mod+Alt+${level}`,
    active: (editor) => editor.isActive("heading", { level }),
    allowed: (editor, place) => textBlock(place) && editor.can().toggleHeading({ level }),
    run: (editor) => blockChange(editor, (chain) => chain.toggleHeading({ level })),
  };
}

const BUTTONS: readonly ButtonSpec[] = [
  {
    name: "Bold",
    keys: "Mod+B",
    icon: Bold,
    active: (editor) => editor.isActive("bold"),
    allowed: (editor, place) => !place.topOnly && markAllowed(editor.state, "bold") && editor.can().toggleBold(),
    run: (editor) => markChange(editor, (chain) => chain.toggleBold()),
  },
  {
    name: "Italic",
    keys: "Mod+I",
    icon: Italic,
    active: (editor) => editor.isActive("italic"),
    allowed: (editor, place) => !place.topOnly && markAllowed(editor.state, "italic") && editor.can().toggleItalic(),
    run: (editor) => markChange(editor, (chain) => chain.toggleItalic()),
  },
  {
    name: "Strikethrough",
    keys: "Mod+Shift+S",
    icon: Strikethrough,
    active: (editor) => editor.isActive("strike"),
    allowed: (editor, place) => !place.topOnly && markAllowed(editor.state, "strike") && editor.can().toggleStrike(),
    run: (editor) => markChange(editor, (chain) => chain.toggleStrike()),
  },
  {
    name: "Code",
    keys: "Mod+E",
    icon: Code,
    active: (editor) => editor.isActive("code"),
    allowed: (editor, place) => !place.topOnly && markAllowed(editor.state, "code") && editor.can().toggleCode(),
    run: (editor) => markChange(editor, (chain) => chain.toggleCode()),
  },
  // The link button opens the address field; see `LinkField`.
  {
    name: "Link",
    icon: LinkIcon,
    active: (editor) => editor.isActive("link"),
    allowed: (editor, place) => !place.topOnly && markAllowed(editor.state, "link") && (editor.isActive("link") || editor.can().setLink({ href: "https://example.com" })),
    run: () => {},
  },
  heading(1, Heading1),
  heading(2, Heading2),
  heading(3, Heading3),
  heading(4, Heading4),
  {
    name: "Bullet list",
    keys: "Mod+Shift+8",
    icon: List,
    active: (editor) => editor.isActive("bulletList"),
    allowed: (editor, place) => textBlock(place) && editor.can().toggleBulletList(),
    run: (editor) => blockChange(editor, (chain) => chain.toggleBulletList()),
  },
  {
    name: "Numbered list",
    keys: "Mod+Shift+7",
    icon: ListOrdered,
    active: (editor) => editor.isActive("orderedList"),
    allowed: (editor, place) => textBlock(place) && editor.can().toggleOrderedList(),
    run: (editor) => blockChange(editor, (chain) => chain.toggleOrderedList()),
  },
  {
    name: "Check list",
    keys: "Mod+Shift+9",
    icon: ListChecks,
    active: (editor) => editor.isActive("taskList"),
    allowed: (editor, place) => textBlock(place) && editor.can().toggleList("taskList", "taskItem"),
    run: (editor) => blockChange(editor, (chain) => chain.toggleList("taskList", "taskItem")),
  },
  {
    name: "Quote",
    keys: "Mod+Shift+B",
    icon: Quote,
    active: (editor) => editor.isActive("blockquote"),
    allowed: (editor, place) => outsideCell(place) && editor.can().toggleBlockquote(),
    run: (editor) => blockChange(editor, (chain) => chain.toggleBlockquote()),
  },
  {
    name: "Code block",
    keys: "Mod+Alt+C",
    icon: SquareCode,
    active: (editor) => editor.isActive("codeBlock"),
    allowed: (editor, place) => outsideCell(place) && editor.can().toggleCodeBlock(),
    run: (editor) => blockChange(editor, (chain) => chain.toggleCodeBlock()),
  },
  {
    name: "Divider",
    icon: Minus,
    allowed: (editor, place) => outsideCell(place) && editor.can().setHorizontalRule(),
    run: (editor) => markChange(editor, (chain) => chain.setHorizontalRule()),
  },
  {
    name: "Undo",
    keys: "Mod+Z",
    icon: Undo2,
    allowed: (editor) => canUndo(editor),
    run: (editor) => {
      editor.commands.undo();
    },
  },
  {
    name: "Redo",
    keys: "Mod+Shift+Z",
    icon: Redo2,
    allowed: (editor) => canRedo(editor),
    run: (editor) => {
      editor.commands.redo();
    },
  },
];

const LINK_INDEX = BUTTONS.findIndex((button) => button.name === "Link");

/** Whether the keyboard is in one of the editor's islands (a node view's own control), not in its text. */
function focusInIsland(editor: Editor): boolean {
  if (typeof document === "undefined" || editor.isDestroyed) return false;
  const active = document.activeElement;
  const dom = editor.view.dom;
  return active instanceof Node && active !== dom && dom.contains(active);
}

/** The direction of the block holding the selection. */
function directionAtCursor(editor: Editor): "rtl" | "ltr" {
  const { $from } = editor.state.selection;
  const block = $from.depth > 0 ? $from.node(1) : editor.state.doc.firstChild;
  if (block === null || block === undefined) return "ltr";
  return blockSide(block.attrs.dir, block.textContent) === "right" ? "rtl" : "ltr";
}

// ─── The link field ───────────────────────────────────────────────────────────

type LinkFieldProps = { editor: Editor; onClose: (backTo: "editor" | "button") => void; dir: "rtl" | "ltr" };

function LinkField({ editor, onClose, dir }: LinkFieldProps) {
  const inputId = useId();
  const errorId = useId();
  const existing = editor.isActive("link");
  const [value, setValue] = useState(() => {
    const href: unknown = editor.getAttributes("link").href;
    return typeof href === "string" ? href : "";
  });
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const apply = () => {
    const result = linkTarget(value);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    const { href } = result;
    const { empty } = editor.state.selection;
    const chain = editor.chain();
    if (existing) chain.extendMarkRange("link").setLink({ href });
    else if (empty) {
      // Nothing selected: the address is inserted as linked text.
      const at = editor.state.selection.from;
      chain.insertContent({ type: "text", text: value.trim(), marks: [{ type: "link", attrs: { href } }] }).setTextSelection(at + value.trim().length);
    } else chain.setLink({ href });
    chain
      .command(({ tr }) => {
        oneUndoStep(tr);
        return true;
      })
      .run();
    onClose("editor");
  };

  const remove = () => {
    editor
      .chain()
      .extendMarkRange("link")
      .unsetLink()
      .command(({ tr }) => {
        oneUndoStep(tr);
        return true;
      })
      .run();
    onClose("editor");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      apply();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose("button");
    }
  };

  return (
    <div role="group" aria-label="Link" dir={dir} data-link-field="" className="flex flex-wrap items-center gap-2 border-t border-border px-2 py-1.5">
      <label htmlFor={inputId} className="sr-only">
        Link address
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder="https://"
        aria-invalid={error !== null}
        aria-describedby={error === null ? undefined : errorId}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        dir="ltr"
        className="min-w-0 flex-1 basis-48 rounded border border-border bg-bg px-2 py-1 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
      />
      <button type="button" onClick={apply} className="min-h-8 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11">
        Apply link
      </button>
      {existing && (
        <button type="button" onClick={remove} className="min-h-8 rounded-md border border-border px-2.5 text-xs font-medium text-danger hover:bg-danger/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11">
          Remove link
        </button>
      )}
      <button type="button" onClick={() => onClose("button")} className="min-h-8 rounded-md px-2.5 text-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11">
        Cancel
      </button>
      {error !== null && (
        <p id={errorId} role="alert" className="basis-full text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

// ─── Shortcuts ────────────────────────────────────────────────────────────────

function onApple(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

/** "Mod+B" as `aria-keyshortcuts` writes it on this device: Control+B, or Meta+B on Apple's. */
function ariaKeys(keys: string): string {
  return keys.replace("Mod", onApple() ? "Meta" : "Control");
}

/** "Mod+B" as people read it on this device: Ctrl+B, or ⌘+B. */
function shownKeys(keys: string): string {
  return keys.replace("Mod", onApple() ? "⌘" : "Ctrl");
}

export const FORMAT_TOOLBAR_HELP = "Alt+F10 in the text moves here; the arrow keys move between buttons; Escape goes back to the text.";

// ─── Keeping the text in place ────────────────────────────────────────────────

/** The element the page scrolls in: the nearest ancestor that scrolls vertically, else the document's. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

/** The element of the top-level block with the cursor: on the screen, and what the person is looking at. */
function cursorBlockElement(editor: Editor): HTMLElement | null {
  if (editor.isDestroyed) return null;
  const { $from } = editor.state.selection;
  const node = editor.view.nodeDOM($from.depth > 0 ? $from.before(1) : 0);
  if (node instanceof HTMLElement) return node;
  return editor.view.dom instanceof HTMLElement ? editor.view.dom : null;
}

type Snapshot = { element: HTMLElement; top: number };

/**
 * Keeps the text still when the toolbar's height changes (the table row or
 * the link field comes or goes), by measurement, not by assumption (fix round
 * 2, N2): before the change, `snapshot()` reads where the cursor's block is on
 * the screen; after the layout, the page scrolls by what is left of its move,
 * whatever the browser corrected already (Chromium's scroll anchoring; Safari
 * has none). What scrolling cannot give back (the toolbar shrinking at the
 * page's top) is reserved as the toolbar's height until the page is scrolled
 * that far. Scroll anchoring is never turned off.
 */
function useKeepTextInPlace(ref: RefObject<HTMLDivElement | null>, editor: Editor): { snapshot: () => void } {
  const pending = useRef<Snapshot | null>(null);
  const reserved = useRef(false);
  const rows = useRef<number | null>(null);

  const snapshot = useCallback(() => {
    const element = cursorBlockElement(editor);
    pending.current = element === null ? null : { element, top: element.getBoundingClientRect().top };
  }, [editor]);

  /** Scrolls by what is left of the move since `before`, and reserves what scrolling cannot give. */
  const settle = useCallback(
    (before: Snapshot) => {
      const wrapper = ref.current;
      if (wrapper === null || !before.element.isConnected) return;
      if (reserved.current) {
        wrapper.style.minHeight = "";
        reserved.current = false;
      }
      const scroller = scrollerOf(wrapper);
      const moved = before.element.getBoundingClientRect().top - before.top;
      if (Math.abs(moved) < 0.5) return;
      if (scroller !== null) scroller.scrollTop += moved;
      const left = before.element.getBoundingClientRect().top - before.top;
      if (left < -0.5) {
        // Moved up and the page cannot scroll back further: the toolbar keeps the height that holds the text.
        wrapper.style.minHeight = `${wrapper.offsetHeight - left}px`;
        reserved.current = true;
      }
    },
    [ref],
  );

  useLayoutEffect(() => {
    const wrapper = ref.current;
    const before = pending.current;
    pending.current = null;
    if (wrapper === null) return;
    // Its rows: the buttons, the table controls and the link field each are one child.
    const count = wrapper.childElementCount;
    const changed = rows.current !== null && rows.current !== count;
    rows.current = count;
    if (changed && before !== null) settle(before);
  });

  useEffect(() => {
    // A reserved height is given back as soon as the page can scroll by it; scroll events do not bubble, so they are caught on the way down.
    const onScroll = () => {
      if (!reserved.current) return;
      const element = cursorBlockElement(editor);
      if (element !== null) settle({ element, top: element.getBoundingClientRect().top });
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [editor, settle]);

  return { snapshot };
}

// ─── The toolbar ──────────────────────────────────────────────────────────────

export type FormatToolbarProps = {
  editor: Editor;
  /** Its second row, shown under the buttons: the table controls, which render nothing outside a table. */
  children?: ReactNode;
};

export function FormatToolbar({ editor, children }: FormatToolbarProps) {
  const helpId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const keep = useKeepTextInPlace(wrapperRef, editor);
  const [, setRevision] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
  const [island, setIsland] = useState(() => focusInIsland(editor));

  const { snapshot } = keep;
  useEffect(() => {
    const onChange = () => setRevision((value) => value + 1);
    // A transaction may bring or take away the table row: where the text is before that, to keep it there.
    const onTransaction = () => {
      snapshot();
      onChange();
    };
    editor.on("transaction", onTransaction);
    editor.on("focus", onChange);
    editor.on("blur", onChange);
    const onFocusChange = () => setIsland(focusInIsland(editor));
    document.addEventListener("focusin", onFocusChange);
    return () => {
      editor.off("transaction", onTransaction);
      editor.off("focus", onChange);
      editor.off("blur", onChange);
      document.removeEventListener("focusin", onFocusChange);
    };
  }, [editor, snapshot]);

  const dir = editor.isDestroyed ? "ltr" : directionAtCursor(editor);
  const backToEditor = useCallback(() => editor.view.focus(), [editor]);
  const roving = useRovingToolbar(BUTTONS.length, dir === "rtl", backToEditor);

  // Alt+F10 in the editor's text moves to the toolbar. Keys from inside an island stay the island's.
  const focusToolbar = roving.focus;
  useEffect(() => {
    const dom = editor.view.dom;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.target !== dom || event.key !== "F10" || !event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      focusToolbar();
    };
    dom.addEventListener("keydown", onKeyDown);
    return () => dom.removeEventListener("keydown", onKeyDown);
  }, [editor, focusToolbar]);

  const closeLink = useCallback(
    (backTo: "editor" | "button") => {
      snapshot();
      setLinkOpen(false);
      if (backTo === "editor") editor.view.focus();
      else window.setTimeout(() => roving.ref.current?.querySelectorAll<HTMLElement>("[data-toolbar-item]")[LINK_INDEX]?.focus(), 0);
    },
    [editor, roving.ref, snapshot],
  );

  if (editor.isDestroyed) return null;
  const { state } = editor;
  const place: Place = { island, cell: inTableCell(state), topOnly: touchesTopLevelOnly(state) };

  return (
    <div ref={wrapperRef} data-format-toolbar="" className="sticky top-0 z-30 mb-2 border-b border-border bg-bg/95 backdrop-blur supports-[backdrop-filter]:bg-bg/80">
      <span id={helpId} className="sr-only">
        {FORMAT_TOOLBAR_HELP}
      </span>
      <div
        ref={roving.ref}
        role="toolbar"
        aria-label="Formatting"
        aria-keyshortcuts="Alt+F10"
        aria-describedby={helpId}
        aria-disabled={island ? true : undefined}
        dir={dir}
        onKeyDown={roving.onKeyDown}
        className="flex items-center gap-0.5 overflow-x-auto px-2 py-1 [scrollbar-width:thin]"
      >
        {BUTTONS.map((spec, index) => {
          const allowed = !island && spec.allowed(editor, place);
          const pressed = spec.active === undefined ? undefined : !island && spec.active(editor);
          const Icon = spec.icon;
          const isLink = index === LINK_INDEX;
          return (
            <span key={spec.name} className="contents">
              {(index === 5 || index === 9 || index === 15) && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />}
              <button
                type="button"
                {...roving.itemProps(index)}
                aria-label={spec.name}
                title={spec.keys === undefined ? spec.name : `${spec.name} (${shownKeys(spec.keys)})`}
                aria-keyshortcuts={spec.keys === undefined ? undefined : ariaKeys(spec.keys)}
                aria-pressed={pressed}
                aria-disabled={allowed ? undefined : true}
                aria-expanded={isLink ? linkOpen : undefined}
                onPointerDown={keepSelection}
                onMouseDown={keepSelection}
                onClick={() => {
                  if (!allowed) return;
                  if (isLink) {
                    snapshot();
                    setLinkOpen((open) => !open);
                    return;
                  }
                  spec.run(editor);
                }}
                className={`inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded transition-colors [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  !allowed ? "cursor-not-allowed text-text-muted/40" : pressed === true ? "bg-accent/20 text-accent" : "text-text-muted hover:bg-surface-2 hover:text-text"
                }`}
              >
                <Icon size={15} aria-hidden />
              </button>
            </span>
          );
        })}
      </div>
      {children}
      {linkOpen && !island && <LinkField editor={editor} dir={dir} onClose={closeLink} />}
    </div>
  );
}
