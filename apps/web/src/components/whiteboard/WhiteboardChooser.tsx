"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { Search, X } from "lucide-react";
import type { WhiteboardKind } from "@axon/shared-types";
import { useLibraryWhiteboards } from "../../hooks/useWhiteboards";
import { WhiteboardThumbnail } from "./WhiteboardThumbnail";

type Props = {
  workspaceId: string;
  /** Filter the chooser to one entity kind. Defaults to whiteboards. */
  kind?: WhiteboardKind;
  open: boolean;
  onClose: () => void;
  onSelect: (whiteboardId: string) => void;
};

export function WhiteboardChooser({ workspaceId, kind = "whiteboard", open, onClose, onSelect }: Props) {
  const [q, setQ] = useState("");
  const [location, setLocation] = useState<"page" | "library" | "any">(kind === "diagram" ? "library" : "any");
  const { data, isLoading } = useLibraryWhiteboards(workspaceId, { q: q || undefined, location, kind });
  const titleLabel = kind === "diagram" ? "Embed an existing diagram" : "Embed an existing whiteboard";

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[640px] max-h-[80vh] bg-bg border border-border rounded-lg shadow-2xl flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <Dialog.Title className="text-sm font-medium text-text">{titleLabel}</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="p-1 rounded hover:bg-surface-2" aria-label="Close">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="px-4 py-3 border-b border-border flex items-center gap-2">
            <div className="relative flex-1">
              <Search size={14} className="absolute left-2 top-2.5 text-text-muted" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by title…"
                className="w-full pl-8 pr-3 py-1.5 bg-surface-2 border border-border rounded-md text-sm text-text"
                autoFocus
              />
            </div>
            <select
              value={location}
              onChange={(e) => setLocation(e.target.value as typeof location)}
              className="px-2 py-1.5 bg-surface-2 border border-border rounded-md text-sm text-text"
            >
              <option value="any">All locations</option>
              <option value="library">Library only</option>
              <option value="page">Page-anchored only</option>
            </select>
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {isLoading ? (
              <div className="text-sm text-text-muted text-center py-8">Loading…</div>
            ) : (data?.items.length ?? 0) === 0 ? (
              <div className="text-sm text-text-muted text-center py-8">No whiteboards match.</div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {data!.items.map((wb) => (
                  <button
                    key={wb.id}
                    type="button"
                    onClick={() => {
                      onSelect(wb.id);
                      onClose();
                    }}
                    className="text-left bg-surface border border-border rounded-md overflow-hidden hover:border-accent transition-colors"
                  >
                    <WhiteboardThumbnail url={wb.thumbnailUrl} className="w-full h-24" />
                    <div className="p-2">
                      <div className="text-sm font-medium text-text truncate">{wb.title}</div>
                      <div className="text-xs text-text-muted truncate">
                        {wb.location === "library" ? "Library" : `Page: ${wb.homePageTitle ?? wb.homePageId}`}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
