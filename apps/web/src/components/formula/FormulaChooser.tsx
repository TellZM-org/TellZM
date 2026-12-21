"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { Search, X } from "lucide-react";
import { useFormulas } from "../../hooks/useFormulas";

type Props = {
  workspaceId: string;
  open: boolean;
  onClose: () => void;
  onSelect: (formulaId: string) => void;
};

export function FormulaChooser({ workspaceId, open, onClose, onSelect }: Props) {
  const [q, setQ] = useState("");
  const { data, isLoading } = useFormulas(workspaceId);
  const items = (data ?? []).filter((f) => {
    if (!q.trim()) return true;
    const needle = q.trim().toLowerCase();
    return f.name.toLowerCase().includes(needle);
  });

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[520px] max-h-[80vh] bg-bg border border-border rounded-lg shadow-2xl flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <Dialog.Title className="text-sm font-medium text-text">Choose a formula</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="p-1 rounded hover:bg-surface-2" aria-label="Close">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>
          <div className="px-4 py-3 border-b border-border">
            <div className="relative">
              <Search size={14} className="absolute left-2 top-2.5 text-text-muted" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search formulas…"
                className="w-full pl-8 pr-3 py-1.5 bg-surface-2 border border-border rounded-md text-sm text-text"
                autoFocus
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            {isLoading ? (
              <p className="text-sm text-text-muted text-center py-8">Loading…</p>
            ) : items.length === 0 ? (
              <p className="text-sm text-text-muted text-center py-8">No formulas match.</p>
            ) : (
              <ul className="space-y-1">
                {items.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(f.id);
                        onClose();
                      }}
                      className="w-full text-left px-3 py-2 rounded-md hover:bg-surface-2 border border-transparent hover:border-border"
                    >
                      <span className="text-sm font-medium text-text">{f.name}</span>
                      <span className="block text-xs text-text-muted capitalize">{f.status}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
