"use client";

import { useRef, useState } from "react";
import {
  Bold,
  Code as CodeIcon,
  Eye,
  Heading2,
  Italic,
  Link2,
  List,
  ListOrdered,
  Pencil,
  Quote,
} from "lucide-react";
import { Markdown } from "./Markdown";

// Reusable Markdown editor: textarea + helper toolbar + Edit/Preview tabs.
// Used by the project document section editor and the project settings
// Description field. Stores plain markdown in `value` — parent persists.
export function MarkdownField({
  value,
  onChange,
  placeholder,
  rows = 4,
  minRows = 4,
  maxRows = 20,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  /** Initial rows. The textarea grows with content up to `maxRows`. */
  rows?: number;
  minRows?: number;
  maxRows?: number;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");

  const wrap = (
    before: string,
    after: string = before,
    fallback: string = "text",
  ) => {
    const ta = ref.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const val = ta.value;
    const sel = val.slice(start, end) || fallback;
    const next = `${val.slice(0, start)}${before}${sel}${after}${val.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      ta.focus();
      const caret = start + before.length + sel.length;
      ta.setSelectionRange(caret, caret);
    });
  };

  const prefixLines = (prefix: string) => {
    const ta = ref.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const val = ta.value;
    const lineStart = val.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = val.indexOf("\n", end);
    const sliceEnd = lineEnd === -1 ? val.length : lineEnd;
    const block = val.slice(lineStart, sliceEnd);
    const transformed = block
      .split("\n")
      .map((line) => `${prefix}${line}`)
      .join("\n");
    onChange(`${val.slice(0, lineStart)}${transformed}${val.slice(sliceEnd)}`);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(lineStart, lineStart + transformed.length);
    });
  };

  const insertLink = () => {
    const url = prompt("URL?")?.trim();
    if (!url) return;
    wrap("[", `](${url})`, "link text");
  };

  const computedRows = Math.max(
    minRows,
    Math.min(maxRows, Math.max(rows, value.split(/\n/).length + 1)),
  );

  return (
    <div className={`border border-border rounded-md bg-bg ${className ?? ""}`}>
      <div className="flex items-center justify-between gap-1 px-2 py-1 border-b border-border bg-surface-2/40">
        <div className="flex flex-wrap items-center gap-0.5">
          <ToolbarBtn onClick={() => prefixLines("## ")} title="Heading">
            <Heading2 size={12} />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => wrap("**")} title="Bold (Ctrl+B)">
            <Bold size={12} />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => wrap("*")} title="Italic (Ctrl+I)">
            <Italic size={12} />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => wrap("`")} title="Inline code">
            <CodeIcon size={12} />
          </ToolbarBtn>
          <span className="w-px h-3 bg-border mx-1" />
          <ToolbarBtn onClick={() => prefixLines("- ")} title="Bullet list">
            <List size={12} />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => prefixLines("1. ")} title="Numbered list">
            <ListOrdered size={12} />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => prefixLines("> ")} title="Quote">
            <Quote size={12} />
          </ToolbarBtn>
          <span className="w-px h-3 bg-border mx-1" />
          <ToolbarBtn onClick={insertLink} title="Link">
            <Link2 size={12} />
          </ToolbarBtn>
        </div>
        <div className="inline-flex items-center rounded border border-border overflow-hidden shrink-0">
          <button
            type="button"
            onClick={() => setMode("edit")}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] ${
              mode === "edit" ? "bg-surface-2 text-text" : "text-text-muted hover:text-text"
            }`}
            title="Edit Markdown"
          >
            <Pencil size={10} /> Edit
          </button>
          <button
            type="button"
            onClick={() => setMode("preview")}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] border-l border-border ${
              mode === "preview" ? "bg-surface-2 text-text" : "text-text-muted hover:text-text"
            }`}
            title="Preview rendered Markdown"
          >
            <Eye size={10} /> Preview
          </button>
        </div>
      </div>
      {mode === "edit" ? (
        <div className="p-2">
          <textarea
            ref={ref}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
                e.preventDefault();
                wrap("**");
              } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
                e.preventDefault();
                wrap("*");
              }
            }}
            rows={computedRows}
            placeholder={placeholder}
            className="w-full px-2 py-1.5 text-sm bg-transparent text-text placeholder:text-text-muted focus:outline-none font-mono resize-y"
          />
        </div>
      ) : (
        <div className="px-3 py-2 min-h-[6rem]">
          {value.trim() === "" ? (
            <p className="text-xs italic text-text-muted">Empty — switch to Edit and write something.</p>
          ) : (
            <Markdown source={value} />
          )}
        </div>
      )}
    </div>
  );
}

function ToolbarBtn({
  onClick,
  title,
  children,
}: {
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="inline-flex items-center justify-center w-6 h-6 rounded text-text-muted hover:text-text hover:bg-surface-2"
    >
      {children}
    </button>
  );
}
