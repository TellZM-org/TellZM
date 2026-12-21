"use client";

/**
 * Node views of the page document for toggle, callout, columns, image and
 * equation, styled like today's block components.
 *
 * Every control is a real button or input inside a `contentEditable={false}`
 * part of the view, so Tab reaches it, Enter or Space operates it, and
 * ProseMirror leaves its events alone. A view writes the document only from a
 * control's handler (a user action), never on mount or on render. Controls
 * that change the document are absent when it is not editable.
 */
import { useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { NodeViewContent, NodeViewWrapper } from "@tiptap/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, ChevronRight, ImageIcon, Minus, Plus } from "lucide-react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { isSafeImageSrc } from "@axon/page-doc";
import { decorationsSayOpen, toggleOpenKey } from "./toggleKeymap";
import type { ToggleOpenMeta } from "./toggleKeymap";
import { isRecord, useNodeViewEditable } from "./view-support";
import type { PageDocNodeViewProps } from "./view-support";

const CONTROL =
  "rounded text-text-muted hover:bg-surface-2 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 disabled:pointer-events-none";

// ─── Toggle ──────────────────────────────────────────────────────────────────

/**
 * Open or closed is a view concern: it is not part of the document and never
 * written. It lives in the editor's toggle plugin (`toggleKeymap.ts`), which
 * the keyboard also uses, and reaches the view as a node decoration.
 */
export function ToggleView({ editor, getPos, decorations }: PageDocNodeViewProps) {
  const open = decorationsSayOpen(decorations ?? []);
  const setOpen = (next: boolean) => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor.view.dispatch(editor.state.tr.setMeta(toggleOpenKey, { pos, open: next } satisfies ToggleOpenMeta));
  };
  return (
    <NodeViewWrapper className="my-1 rounded-lg border border-border bg-surface">
      <div className="flex items-start gap-1 px-2 py-1.5">
        <span contentEditable={false} className="flex-shrink-0">
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? "Collapse toggle" : "Expand toggle"}
            onClick={() => setOpen(!open)}
            className={`mt-0.5 p-0.5 ${CONTROL}`}
          >
            {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
          </button>
        </span>
        <NodeViewContent
          data-toggle-open={open ? "true" : "false"}
          className="flex-1 min-w-0 text-sm text-text [&>div>summary]:font-medium [&>div>summary]:list-none [&>div>[data-toggle-body]]:mt-1 [&>div>[data-toggle-body]]:pl-1 [&[data-toggle-open=false]>div>[data-toggle-body]]:hidden"
        />
      </div>
    </NodeViewWrapper>
  );
}

// ─── Callout ─────────────────────────────────────────────────────────────────

const CALLOUT_COLORS: ReadonlyMap<string, string> = new Map([
  ["blue", "bg-info/10 border-info/30"],
  ["green", "bg-success/10 border-success/30"],
  ["yellow", "bg-warning/10 border-warning/30"],
  ["red", "bg-danger/10 border-danger/30"],
  ["purple", "bg-accent/10 border-accent/30"],
]);
const DEFAULT_CALLOUT_COLOR = "bg-info/10 border-info/30";
const CALLOUT_ICONS = ["💡", "📌", "⚠️", "✅", "❗", "ℹ️", "🔥", "📝"];

const MENU = "z-50 min-w-[10rem] rounded-lg border border-border bg-surface p-1 shadow-lg";
const MENU_ITEM = "flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded cursor-pointer outline-none data-[highlighted]:bg-surface-2";

export function CalloutView({ node, editor, updateAttributes, options }: PageDocNodeViewProps) {
  const editable = useNodeViewEditable(editor, options);
  const icon = typeof node.attrs.icon === "string" ? node.attrs.icon : "💡";
  const color = typeof node.attrs.color === "string" ? node.attrs.color : "blue";
  return (
    <NodeViewWrapper className={`my-1 flex gap-3 rounded-lg border p-3 ${CALLOUT_COLORS.get(color) ?? DEFAULT_CALLOUT_COLOR}`}>
      <span contentEditable={false} className="flex-shrink-0 text-lg leading-6">
        {editable ? (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" aria-label={`Callout icon and colour: ${icon}, ${color}`} className={`px-0.5 ${CONTROL}`}>
                {icon}
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className={MENU} align="start">
                <DropdownMenu.Label className="px-2 py-1 text-xs text-text-muted">Icon</DropdownMenu.Label>
                <div className="grid grid-cols-4">
                  {CALLOUT_ICONS.map((choice) => (
                    <DropdownMenu.Item
                      key={choice}
                      aria-label={`Icon ${choice}`}
                      onSelect={() => updateAttributes({ icon: choice })}
                      className={`${MENU_ITEM} justify-center text-lg ${choice === icon ? "bg-surface-2" : ""}`}
                    >
                      {choice}
                    </DropdownMenu.Item>
                  ))}
                </div>
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Label className="px-2 py-1 text-xs text-text-muted">Colour</DropdownMenu.Label>
                {[...CALLOUT_COLORS.entries()].map(([name, classes]) => (
                  <DropdownMenu.Item key={name} aria-label={`Colour ${name}`} onSelect={() => updateAttributes({ color: name })} className={MENU_ITEM}>
                    <span aria-hidden className={`h-3 w-3 rounded-full border ${classes}`} />
                    <span className="capitalize">{name}</span>
                    {name === color && <span className="ml-auto text-xs text-text-muted">current</span>}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        ) : (
          <span aria-hidden>{icon}</span>
        )}
      </span>
      <NodeViewContent className="flex-1 min-w-0 text-sm text-text" />
    </NodeViewWrapper>
  );
}

// ─── Columns ─────────────────────────────────────────────────────────────────

const RATIOS: ReadonlyMap<number, readonly string[]> = new Map([
  [2, ["1:1", "2:1", "1:2", "3:1", "1:3"]],
  [3, ["1:1:1", "2:1:1", "1:2:1", "1:1:2"]],
  [4, ["1:1:1:1"]],
]);
const RATIO_LABELS: ReadonlyMap<string, string> = new Map([
  ["1:1", "equal"],
  ["2:1", "wide left"],
  ["1:2", "wide right"],
  ["3:1", "three quarters left"],
  ["1:3", "three quarters right"],
  ["1:1:1", "equal"],
  ["2:1:1", "wide left"],
  ["1:2:1", "wide centre"],
  ["1:1:2", "wide right"],
  ["1:1:1:1", "equal"],
]);
const SAFE_RATIO = /^[1-9](?::[1-9]){1,3}$/;
const MIN_COLUMNS = 2;
const MAX_COLUMNS = 4;

function equalRatio(count: number): string {
  return Array.from({ length: count }, () => "1").join(":");
}

/** The stored ratio when it fits the columns there are, else equal widths. */
function effectiveRatio(props: Record<string, unknown>, count: number): string {
  const ratio = props.ratio;
  if (typeof ratio === "string" && SAFE_RATIO.test(ratio) && ratio.split(":").length === count) return ratio;
  return equalRatio(count);
}

function gridTemplate(ratio: string): string {
  return ratio
    .split(":")
    .map((part) => `minmax(0, ${part}fr)`)
    .join(" ");
}

export function ColumnListView({ node, editor, getPos, options }: PageDocNodeViewProps) {
  const editable = useNodeViewEditable(editor, options);
  const count = node.childCount;
  const props = isRecord(node.attrs.props) ? node.attrs.props : {};
  const ratio = effectiveRatio(props, count);
  const ratios = RATIOS.get(count) ?? [];

  /**
   * The column list as it is now, read when a control is used rather than at
   * the last render: a remote change may have landed in between.
   */
  const current = (): { pos: number; list: PMNode; props: Record<string, unknown> } | null => {
    const pos = getPos();
    if (typeof pos !== "number") return null;
    const list = editor.state.doc.nodeAt(pos);
    if (list === null || list.type.name !== "columnList") return null;
    return { pos, list, props: isRecord(list.attrs.props) ? list.attrs.props : {} };
  };

  /** The column list's props after a change of column count: equal widths, and the count where one was stored. */
  const propsForCount = (props: Record<string, unknown>, next: number): Record<string, unknown> => ({
    ...props,
    ratio: equalRatio(next),
    ...("columnCount" in props ? { columnCount: next } : {}),
  });

  const setRatio = (choice: string) => {
    const now = current();
    if (now === null) return;
    editor.view.dispatch(editor.state.tr.setNodeAttribute(now.pos, "props", { ...now.props, ratio: choice }));
  };

  const addColumn = () => {
    const now = current();
    const { schema } = editor.state;
    const column = schema.nodes.column;
    const paragraph = schema.nodes.paragraph;
    if (now === null || column === undefined || paragraph === undefined || now.list.childCount >= MAX_COLUMNS) return;
    const tr = editor.state.tr.insert(now.pos + now.list.nodeSize - 1, column.create(null, paragraph.create()));
    tr.setNodeAttribute(now.pos, "props", propsForCount(now.props, now.list.childCount + 1));
    editor.view.dispatch(tr);
  };

  /** Removes the last column; what it held moves to the end of the column before it. */
  const removeColumn = () => {
    const now = current();
    const last = now?.list.lastChild ?? null;
    if (now === null || last === null || now.list.childCount <= MIN_COLUMNS) return;
    const lastStart = now.pos + 1 + now.list.content.size - last.nodeSize;
    const tr = editor.state.tr;
    const onlyEmpty = last.childCount === 0 || (last.childCount === 1 && last.firstChild?.isTextblock === true && last.firstChild.content.size === 0);
    if (!onlyEmpty) tr.insert(lastStart - 1, last.content);
    const from = tr.mapping.map(lastStart);
    tr.delete(from, from + last.nodeSize);
    tr.setNodeAttribute(now.pos, "props", propsForCount(now.props, now.list.childCount - 1));
    editor.view.dispatch(tr);
  };

  /** Left and right (mirrored right to left), Home and End move between the toolbar's enabled controls. */
  const onToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button")).filter((button) => !button.disabled);
    const at = controls.findIndex((button) => button === document.activeElement);
    if (controls.length === 0 || at < 0) return;
    const rtl = event.currentTarget.closest('[dir="rtl"]') !== null;
    let next: number;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = controls.length - 1;
    else if (event.key === "ArrowRight") next = at + (rtl ? -1 : 1);
    else if (event.key === "ArrowLeft") next = at + (rtl ? 1 : -1);
    else return;
    event.preventDefault();
    controls[(next + controls.length) % controls.length]?.focus();
  };

  const gridStyle = { "--page-columns": gridTemplate(ratio) } as CSSProperties;

  return (
    <NodeViewWrapper className="my-1">
      {editable && (
        <div contentEditable={false} role="toolbar" aria-label="Column layout" onKeyDown={onToolbarKeyDown} className="mb-2 flex flex-wrap items-center gap-1">
          {ratios.map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={choice === ratio}
              aria-label={`Column widths: ${RATIO_LABELS.get(choice) ?? choice} (${choice})`}
              onClick={() => setRatio(choice)}
              className={`px-2 py-0.5 text-[10px] ${CONTROL} ${choice === ratio ? "bg-accent text-white hover:bg-accent-hover hover:text-white" : "bg-surface-2"}`}
            >
              {choice}
            </button>
          ))}
          <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          <button type="button" aria-label="Add a column" disabled={count >= MAX_COLUMNS} onClick={addColumn} className={`p-1 ${CONTROL}`}>
            <Plus size={12} aria-hidden />
          </button>
          <button type="button" aria-label="Remove the last column" disabled={count <= MIN_COLUMNS} onClick={removeColumn} className={`p-1 ${CONTROL}`}>
            <Minus size={12} aria-hidden />
          </button>
        </div>
      )}
      <NodeViewContent
        data-column-grid=""
        style={gridStyle}
        className="[&>div]:grid [&>div]:gap-3 [&>div]:[grid-template-columns:var(--page-columns)] [&>div>[data-column]]:min-w-0 [&>div>[data-column]]:min-h-[3rem] [&>div>[data-column]]:rounded-lg [&>div>[data-column]]:border [&>div>[data-column]]:border-border [&>div>[data-column]]:bg-surface [&>div>[data-column]]:p-2.5"
      />
    </NodeViewWrapper>
  );
}

// ─── Image ───────────────────────────────────────────────────────────────────

export function ImageView({ node, editor, selected, updateAttributes, options }: PageDocNodeViewProps) {
  const editable = useNodeViewEditable(editor, options);
  const url = typeof node.attrs.url === "string" ? node.attrs.url : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const width = typeof node.attrs.width === "number" ? node.attrs.width : undefined;
  // What the person is typing; null while they are not editing, so the input
  // shows the stored address and follows a remote change or an undo.
  const [draft, setDraft] = useState<string | null>(null);
  const shown = url !== "" && isSafeImageSrc(url);

  /** Writes the typed address, if one was typed and it differs; a blur without an edit writes nothing. */
  const confirmUrl = () => {
    if (draft !== null && draft !== url) updateAttributes({ url: draft });
    setDraft(null);
  };
  const onUrlKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      confirmUrl();
    }
  };

  return (
    <NodeViewWrapper contentEditable={false} className={`my-1 rounded-lg ${selected ? "ring-2 ring-accent/40" : ""}`}>
      {shown ? (
        <div className="space-y-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={alt} style={width === undefined ? undefined : { maxWidth: width }} className="h-auto max-w-full rounded-lg" />
          {editable && (
            <input
              type="text"
              aria-label="Image alternative text"
              value={alt}
              onChange={(event) => updateAttributes({ alt: event.target.value })}
              placeholder="Alt text..."
              className="w-full border-b border-border bg-transparent pb-1 text-xs text-text-muted outline-none focus-visible:border-accent"
            />
          )}
        </div>
      ) : editable ? (
        <div className="space-y-2 rounded-lg border border-dashed border-border bg-surface p-4">
          <div className="flex items-center gap-2 text-text-muted">
            <ImageIcon size={16} aria-hidden />
            <span className="text-xs">{url === "" ? "Add image URL" : "This image address cannot be shown"}</span>
          </div>
          <input
            type="url"
            aria-label="Image address"
            value={draft ?? url}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={confirmUrl}
            onKeyDown={onUrlKeyDown}
            placeholder="https://..."
            className="w-full rounded border border-border bg-surface-2 px-2 py-1.5 text-sm text-text outline-none focus-visible:border-accent"
          />
        </div>
      ) : (
        <div className="flex items-center justify-center rounded-lg border border-dashed border-border bg-surface py-8">
          <ImageIcon size={24} className="text-text-muted" aria-label={alt || "Image"} />
        </div>
      )}
    </NodeViewWrapper>
  );
}

// ─── Equation ────────────────────────────────────────────────────────────────

export function EquationView({ node, editor, selected, updateAttributes, options }: PageDocNodeViewProps) {
  const editable = useNodeViewEditable(editor, options);
  const expression = typeof node.attrs.expression === "string" ? node.attrs.expression : "";
  return (
    <NodeViewWrapper contentEditable={false} className={`my-1 py-1 rounded-lg ${selected ? "ring-2 ring-accent/40" : ""}`}>
      {editable ? (
        <input
          type="text"
          aria-label="Equation"
          value={expression}
          onChange={(event) => updateAttributes({ expression: event.target.value })}
          placeholder="Enter equation (e.g. E = mc²)"
          className="w-full rounded-lg border border-border bg-surface-2 px-4 py-3 text-center font-mono text-sm text-text placeholder:text-text-muted focus:border-accent focus:outline-none"
        />
      ) : (
        <div className="rounded-lg border border-border bg-surface-2 px-4 py-3 text-center font-mono text-sm text-text">{expression || "Empty equation"}</div>
      )}
    </NodeViewWrapper>
  );
}
