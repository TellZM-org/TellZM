"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Maximize2, X } from "lucide-react";
import { useWhiteboardScene } from "../../../hooks/useWhiteboards";
import { WhiteboardEditor } from "../../whiteboard/WhiteboardEditor";

type Props = { whiteboardId: string };

type SaveState = "saved" | "saving" | "unsaved";

const SAVE_LABELS: Record<SaveState, string> = {
  saved: "Saved",
  saving: "Saving…",
  unsaved: "Unsaved",
};

export function WhiteboardBlock({ whiteboardId }: Props) {
  const { data: wb, isLoading, error, isFetchedAfterMount } = useWhiteboardScene(whiteboardId);
  const [expanded, setExpanded] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");

  if (error && !wb) {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-danger text-center">Source whiteboard no longer available</div>;
  }
  if (!wb || !isFetchedAfterMount) {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center">Loading whiteboard…</div>;
  }
  if (wb.kind === "diagram") {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center">This row is a diagram, not a whiteboard. Use a /diagram block instead.</div>;
  }

  const readOnly = wb.callerAccess !== "EDIT";

  return (
    <div className="relative group">
      <div className="flex items-center justify-between mb-1 text-xs text-text-muted">
        <span className="font-medium text-text">{wb.title}</span>
        <div className="flex items-center gap-2">
          <span data-state={saveState} className={saveState === "saving" ? "text-warning" : saveState === "unsaved" ? "text-danger" : "text-success"}>
            {SAVE_LABELS[saveState]}
          </span>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="p-1 rounded hover:bg-surface-2"
              aria-label="Expand whiteboard"
            >
              <Maximize2 size={14} />
            </button>
          )}
        </div>
      </div>
      <WhiteboardEditor whiteboard={wb} readOnly={readOnly} onSaveStateChange={setSaveState} />

      <Dialog.Root open={expanded} onOpenChange={setExpanded}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-black/60 z-40" />
          <Dialog.Content className="fixed inset-4 z-50 bg-bg border border-border rounded-lg shadow-2xl flex flex-col">
            <div className="flex items-center justify-between px-4 py-2 border-b border-border">
              <Dialog.Title className="text-sm font-medium text-text">{wb.title}</Dialog.Title>
              <Dialog.Close asChild>
                <button type="button" className="p-1 rounded hover:bg-surface-2" aria-label="Close">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className="flex-1 p-2">
              <WhiteboardEditor whiteboard={wb} readOnly={readOnly} onSaveStateChange={setSaveState} fillHeight />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
