"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { RefObject } from "react";
import { getRuntimeConfig } from "../../lib/runtime-config";
import { DialogContent } from "../ui/DialogContent";

export function AboutDialog({
  open,
  onOpenChange,
  restoreFocusFallbackRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
}) {
  const { version, sourceUrl } = getRuntimeConfig();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <DialogContent
          restoreFocusFallbackRef={restoreFocusFallbackRef}
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 w-[min(calc(100%-2rem),24rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-surface p-6 shadow-xl focus:outline-none"
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold text-text">TellZM</Dialog.Title>
            <Dialog.Close type="button" aria-label="Close" className="rounded p-1 text-text-muted hover:text-text">
              <X size={18} />
            </Dialog.Close>
          </div>
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-text-muted">Version</dt>
              <dd className="text-text">{version ?? "development version"}</dd>
            </div>
            <div>
              <dt className="text-text-muted">Licence</dt>
              <dd className="text-text">
                AGPL-3.0,{" "}
                <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  see the source code of this version
                </a>
              </dd>
            </div>
          </dl>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
