"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Settings, X } from "lucide-react";
import type { RefObject } from "react";
import { DialogContent } from "./DialogContent";

type Props = {
  title?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
  children: React.ReactNode;
};

export function EntitySettingsDialog({
  title = "Settings",
  open,
  onOpenChange,
  restoreFocusFallbackRef,
  children,
}: Props) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 p-4" />
        <DialogContent
          restoreFocusFallbackRef={restoreFocusFallbackRef}
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 w-full max-w-lg max-h-[85vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-surface shadow-xl focus:outline-none"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <Dialog.Title className="text-sm font-semibold text-text flex items-center gap-2">
              <Settings size={14} className="text-text-muted" />
              {title}
            </Dialog.Title>
            <Dialog.Close
              type="button"
              className="text-text-muted hover:text-text rounded p-1"
              aria-label={`Close ${title}`}
            >
              <X size={16} />
            </Dialog.Close>
          </div>
          <div className="p-4 space-y-4">{children}</div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}