"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { Workflow, Search, Loader2 } from "lucide-react";
import { useFormProcessTemplates } from "../../hooks/useFormProcess";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type Template = {
  id: string;
  name: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  slaHours: number;
  nodeCount: number;
};

type Props = {
  workspaceId: string;
  workspaceSlug: string;
  open: boolean;
  onClose: () => void;
};

/**
 * Cmd+K-style palette listing every published process the user can run.
 * Click → trigger form. Searchable, keyboard-navigable.
 */
export function StartProcessPalette({ workspaceId, workspaceSlug, open, onClose }: Props) {
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data, isLoading } = useFormProcessTemplates(workspaceId);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  const published = useMemo(() => {
    const all = ((data ?? []) as Template[]).filter((t) => t.status === "PUBLISHED");
    if (!query.trim()) return all;
    const q = query.toLowerCase();
    return all.filter((t) => t.name.toLowerCase().includes(q));
  }, [data, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const launch = (id: string) => {
    onClose();
    router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/templates/${id}/trigger`);
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content className="fixed top-[15%] left-1/2 -translate-x-1/2 w-full max-w-lg bg-surface border border-border rounded-lg shadow-2xl z-50">
          <Dialog.Title className="sr-only">Start a process</Dialog.Title>
          <div className="px-3 py-2.5 border-b border-border flex items-center gap-2">
            <Search size={14} className="text-text-muted shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActiveIdx((i) => Math.min(i + 1, published.length - 1));
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActiveIdx((i) => Math.max(i - 1, 0));
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  const t = published[activeIdx];
                  if (t) launch(t.id);
                }
                if (e.key === "Escape") onClose();
              }}
              placeholder="Search processes…"
              className="flex-1 px-1 py-1 text-sm bg-transparent text-text placeholder:text-text-muted focus:outline-none"
            />
            <span className="text-[10px] text-text-muted">↑↓ ↵</span>
          </div>

          <div className="max-h-[60vh] overflow-y-auto py-1">
            {isLoading ? (
              <div className="flex items-center justify-center py-8 text-xs text-text-muted">
                <Loader2 className="animate-spin mr-2" size={12} /> Loading processes…
              </div>
            ) : published.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-text-muted">
                {query
                  ? `No published process matches "${query}"`
                  : "No published processes yet — ask an admin to create one."}
              </div>
            ) : (
              published.map((t, i) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => launch(t.id)}
                  onMouseEnter={() => setActiveIdx(i)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-left ${
                    i === activeIdx ? "bg-accent/10" : "hover:bg-surface-2/60"
                  }`}
                >
                  <Workflow size={14} className="text-accent shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-text truncate">{t.name}</div>
                    <div className="text-[10px] text-text-muted">
                      {t.nodeCount} stage{t.nodeCount === 1 ? "" : "s"} · {t.slaHours}h SLA
                    </div>
                  </div>
                  {i === activeIdx && (
                    <span className="text-[10px] text-accent">Start →</span>
                  )}
                </button>
              ))
            )}
          </div>

          <div className="px-3 py-2 border-t border-border text-[10px] text-text-muted">
            Pick a process to start a new run. The trigger form opens — fill it and submit.
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
