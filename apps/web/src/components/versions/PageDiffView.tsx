"use client";

import type { PageSnapshotPayload } from "@axon/shared-types";
import { blockToMarkdown } from "@axon/page-doc";

/**
 * Read-only preview of a page snapshot.
 *
 * Each block is shown as its Markdown, read with the package reader whatever
 * shape the block was stored in (spec 079, T048). The Markdown is text, never
 * HTML (R-B14): it is rendered as a text node in a pre-wrapped block. This is
 * enough to confirm "is this the version I want to restore?"
 */
export function PageDiffView({ payload }: { payload: PageSnapshotPayload }) {
  return (
    <div className="h-full overflow-y-auto p-6 max-w-3xl mx-auto">
      <h1 className="text-2xl font-semibold text-text mb-4">{payload.title}</h1>
      <div className="space-y-2">
        {payload.blocks.length === 0 ? (
          <div className="text-text-muted text-sm italic">This version has no blocks.</div>
        ) : (
          payload.blocks.map((b) => (
            <div key={b.id} className="border border-border rounded p-3 bg-surface">
              <div className="text-text-muted text-xs uppercase tracking-wider mb-1">{b.type}</div>
              <div data-block-markdown className="text-text text-sm whitespace-pre-wrap break-words">
                {blockToMarkdown({ id: b.id, type: b.type, content: b.content, props: b.props, direction: b.direction })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
