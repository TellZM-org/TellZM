"use client";

import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { DialogContent } from "../../ui/DialogContent";

type Props = {
  title: string;
  description: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
};

/** The frame of the three history windows of a report: mounted means open. */
export function HistoryDialog({ title, description, wide = false, onClose, children }: Props) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <DialogContent
          className={`fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%-2rem)] ${wide ? "max-w-3xl" : "max-w-md"} -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-surface p-6 shadow-xl`}
        >
          <div className="mb-1 flex items-start justify-between gap-4">
            <Dialog.Title className="text-lg font-semibold text-text">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="Close" className="rounded p-1 text-text-muted hover:bg-surface-2 hover:text-text">
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-4 text-sm text-text-muted">{description}</Dialog.Description>
          {children}
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Loading or a failure with a way to try again; the content otherwise. */
export function Loaded({ query, children }: {
  query: { isPending: boolean; isError: boolean; refetch: () => unknown };
  children: ReactNode;
}) {
  if (query.isPending) return <p role="status" className="py-8 text-center text-sm text-text-muted">Loading…</p>;
  if (query.isError) {
    return (
      <div role="alert" className="py-8 text-center text-sm text-text-muted">
        <p>This could not be loaded.</p>
        <button type="button" onClick={() => void query.refetch()} className="mt-2 text-accent hover:underline">Try again</button>
      </div>
    );
  }
  return <>{children}</>;
}
