"use client";

import { List } from "lucide-react";
import { blockPlainText } from "@axon/page-doc";

type Block = {
  /** Undefined for an island nested in a column or a toggle: it has no row of its own. */
  id?: string;
  type: string;
  content: unknown;
  props: Record<string, unknown>;
  direction: string;
};

type Props = {
  block: Block;
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
  allBlocks?: Block[];
};

/** The heading's level; anything that is not a positive whole number is read as 2, the default level. */
function headingLevel(props: Record<string, unknown>): number {
  const level = props.level;
  return typeof level === "number" && Number.isInteger(level) && level >= 1 ? level : 2;
}

/** The heading's node view on the page (T022 puts `data-block-id` on every top-level node view). */
function scrollToBlock(id: string): void {
  // Inside a quoted attribute value only a quote and a backslash need escaping.
  const selector = `[data-block-id="${id.replace(/["\\]/g, "\\$&")}"]`;
  document.querySelector(selector)?.scrollIntoView({ behavior: "smooth" });
}

/**
 * The headings of the page, in order. A heading's text is read with the
 * package reader, whatever shape it is stored in (a heading node, or a string
 * or `{text}` stored before the one block format); it is shown as text.
 */
export function TOCBlock({ block, allBlocks = [] }: Props) {
  const headings = allBlocks.filter((b) => b.type === "heading");

  return (
    <div dir={block.direction === "auto" ? undefined : block.direction}>
      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2 mb-3">
          <List size={16} className="text-text-muted" />
          <span className="text-sm font-medium text-text">Table of Contents</span>
        </div>
        {headings.length === 0 ? (
          <p className="text-xs text-text-muted">No headings found.</p>
        ) : (
          <ul className="space-y-1">
            {headings.map((h) => {
              const level = headingLevel(h.props);
              const text = blockPlainText({ id: h.id ?? "", type: h.type, content: h.content, props: h.props, direction: h.direction }).trim() || "Untitled";
              return (
                <li
                  key={h.id}
                  style={{ paddingLeft: `${(level - 1) * 12}px` }}
                >
                  <button
                    type="button"
                    onClick={() => { if (h.id !== undefined) scrollToBlock(h.id); }}
                    className="text-sm text-accent hover:underline cursor-pointer text-left"
                  >
                    {text}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
