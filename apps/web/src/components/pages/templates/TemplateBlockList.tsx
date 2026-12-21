"use client";

import { blockPlainText } from "@axon/page-doc";

/** A template version's block as the API hands it out: in the one block format, or as stored when the package does not recognise it. */
export type TemplateBlockEntry = Record<string, unknown>;

type Props = { blocks: TemplateBlockEntry[] };

/** The text a person reads in a template block, whatever shape it is stored in; a dash when it has none. */
function blockText(block: TemplateBlockEntry): string {
  const type = typeof block.type === "string" ? block.type : "paragraph";
  const text = blockPlainText({ id: "", type, content: block.content, props: block.props ?? {} }).trim();
  return text === "" ? "—" : text;
}

/**
 * The blocks of a template version in the template editor's content tab
 * (spec 079, phase 8): each block's type and its text, read with the package
 * reader and shown as text, never as HTML.
 */
export function TemplateBlockList({ blocks }: Props) {
  if (blocks.length === 0) return <p className="text-sm text-text-muted">No content blocks in this template version.</p>;
  return (
    <>
      {blocks.map((block, i) => (
        <div key={i} className="flex items-start gap-3 p-3 bg-surface border border-border rounded-lg">
          <span data-template-block-type className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded font-mono">
            {typeof block.type === "string" ? block.type : ""}
          </span>
          <p data-template-block-text className="text-sm text-text truncate flex-1">
            {blockText(block)}
          </p>
        </div>
      ))}
    </>
  );
}
