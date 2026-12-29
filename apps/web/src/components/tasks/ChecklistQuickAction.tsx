"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { CheckSquare, Loader2, Plus, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, errorText } from "../../lib/api-client";
import { useToggleChecklistItem } from "../../hooks/useChecklist";
import { useToast } from "../ui/Toast";
import { useViewOnlyReason } from "../access/ViewOnly";

type ChecklistItem = {
  id: string;
  title: string;
  isCompleted: boolean;
  isRecurring: boolean;
  sortOrder: number;
  mandatory?: boolean;
};

type Props = {
  taskId: string;
  /** When known from the parent list (`_count.checklistItems`), used for the closed-state badge. */
  totalHint?: number;
  /** When known from the parent list, used as a fallback closed-state completed count. */
  completedHint?: number;
  /** Optional: completed/total embedded directly when items already in scope (e.g. exported task). */
  inlineItems?: ChecklistItem[];
  /** Tweak compact display (e.g. inside a tight table cell). Defaults to true. */
  compact?: boolean;
};

/**
 * Inline checklist quick action. Shows a "X / Y" badge that opens a popover where
 * users can toggle / add / remove checklist items without opening the task drawer.
 *
 * Used from the project Table view and List view to allow editing checklist items
 * without leaving the row.
 */
export function ChecklistQuickAction({
  taskId,
  totalHint,
  completedHint,
  inlineItems,
  compact = true,
}: Props) {
  const refusal = useViewOnlyReason();
  const isViewOnly = refusal !== undefined;
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const toggleMutation = useToggleChecklistItem(taskId);

  // Fetch the full task lazily once the popover opens. The cache is shared with
  // TaskDetailPanel so opening the panel afterwards reuses this data, and so
  // optimistic toggles flowing through useToggleChecklistItem reflect here too.
  const { data: task, isLoading } = useQuery({
    queryKey: ["task", taskId],
    queryFn: () => api.get<Record<string, unknown>>(`/tasks/${taskId}`),
    enabled: open,
    staleTime: 5_000,
    retry: (failureCount, err) => {
      if (err instanceof ApiError && err.status === 404) return false;
      return failureCount < 2;
    },
  });

  const fetched = task?.["checklistItems"] as ChecklistItem[] | undefined;
  const items: ChecklistItem[] = fetched ?? inlineItems ?? [];

  const total = items.length || totalHint || 0;
  // We only know the completed count when items are loaded or when the parent
  // explicitly passed `completedHint`. With just `_count`-based totals, render
  // a single number badge ("3") instead of misleading "0/3" until the popover
  // opens and hydrates the full list.
  const completedKnown = items.length > 0 || completedHint !== undefined;
  const completed = items.length
    ? items.filter((i) => i.isCompleted).length
    : (completedHint ?? 0);
  const progress = total > 0 ? completed / total : 0;

  // Position the popover beneath the trigger
  useEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const PANEL_W = 280;
    let left = rect.left;
    if (left + PANEL_W > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - PANEL_W - 8);
    }
    setPos({ top: rect.bottom + 4, left });
  }, [open]);

  // Outside click & Escape
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!popoverRef.current || !triggerRef.current) return;
      if (
        !popoverRef.current.contains(e.target as Node) &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setAdding(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setAdding(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["task", taskId] });
    void qc.invalidateQueries({ queryKey: ["tasks"] });
  }, [qc, taskId]);

  const handleAdd = useCallback(async () => {
    const title = newTitle.trim();
    if (!title) return;
    try {
      await api.post(`/tasks/${taskId}/checklist`, { title });
      setNewTitle("");
      setAdding(false);
      refresh();
    } catch (err) {
      toast("error", errorText(err, "The item could not be added."));
    }
  }, [newTitle, taskId, refresh, toast]);

  const handleDelete = useCallback(
    async (itemId: string) => {
      try {
        await api.delete(`/tasks/${taskId}/checklist/${itemId}`);
        refresh();
      } catch (err) {
        toast("error", errorText(err, "The item could not be deleted."));
      }
    },
    [taskId, refresh, toast],
  );

  const handleToggle = useCallback(
    (item: ChecklistItem) => {
      toggleMutation.mutate({ itemId: item.id, isCompleted: !item.isCompleted });
    },
    [toggleMutation],
  );

  const showBadge = total > 0 || open;
  const sizeCls = compact ? "h-5 px-1.5 text-[10px]" : "h-6 px-2 text-xs";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title={total > 0 ? `${completed} / ${total} done` : isViewOnly ? "No checklist items" : "Add checklist items"}
        className={`inline-flex items-center gap-1 rounded border border-border ${sizeCls} ${
          showBadge ? "text-text" : "text-text-muted opacity-60 hover:opacity-100"
        } hover:bg-surface-2 transition-colors`}
      >
        <CheckSquare size={compact ? 11 : 13} />
        {total > 0 ? (
          <span className="tabular-nums font-medium">
            {completedKnown ? `${completed}/${total}` : total}
          </span>
        ) : (
          <span className="opacity-70">—</span>
        )}
      </button>

      {open && pos && (
        <div
          ref={popoverRef}
          style={{ position: "fixed", top: pos.top, left: pos.left, zIndex: 70, width: 280 }}
          className="bg-surface border border-border rounded-lg shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header + progress */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-border">
            <div className="flex items-center gap-2 text-xs text-text">
              <CheckSquare size={13} className="text-text-muted" />
              <span className="font-medium">Checklist</span>
              <span className="text-text-muted">
                {completed}/{total}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-text-muted hover:text-text"
              aria-label="Close"
            >
              <X size={13} />
            </button>
          </div>
          <div className="px-3 pt-2">
            <div className="w-full h-1 bg-surface-2 rounded-full">
              <div
                className="h-full bg-success rounded-full transition-all"
                style={{ width: `${progress * 100}%` }}
              />
            </div>
          </div>

          {/* Items */}
          <div title={refusal} className="max-h-72 overflow-y-auto px-2 py-2 space-y-0.5">
            {isLoading && items.length === 0 ? (
              <div className="flex items-center justify-center py-4 text-xs text-text-muted">
                <Loader2 size={12} className="animate-spin mr-2" /> Loading…
              </div>
            ) : items.length === 0 ? (
              <div className="px-2 py-4 text-center text-xs text-text-muted">
                No checklist items yet.
              </div>
            ) : (
              items.map((item) => (
                <div
                  key={item.id}
                  className="group flex items-center gap-2 rounded px-1.5 py-1 hover:bg-surface-2"
                >
                  <input
                    type="checkbox"
                    checked={item.isCompleted}
                    onChange={() => handleToggle(item)}
                    disabled={isViewOnly}
                    aria-label={item.title}
                    className="rounded border-border accent-accent"
                  />
                  <span
                    className={`flex-1 text-xs ${
                      item.isCompleted ? "line-through text-text-muted" : "text-text"
                    }`}
                  >
                    {item.title}
                  </span>
                  {item.mandatory && (
                    <span
                      className="text-[9px] uppercase tracking-wider text-warning"
                      title="Mandatory item"
                    >
                      MAND
                    </span>
                  )}
                  {!isViewOnly && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(item.id)}
                      className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger"
                      aria-label="Delete item"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Add row */}
          <div className={isViewOnly ? "hidden" : "px-2 pb-2 pt-1 border-t border-border"}>
            {isViewOnly ? null : adding ? (
              <div className="flex items-center gap-1">
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAdd();
                    }
                    if (e.key === "Escape") {
                      setAdding(false);
                      setNewTitle("");
                    }
                  }}
                  autoFocus
                  placeholder="Item title…"
                  className="flex-1 px-2 py-1 text-xs bg-surface-2 border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => void handleAdd()}
                  disabled={!newTitle.trim()}
                  className="px-2 py-1 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
                >
                  Add
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="flex items-center gap-1 px-2 py-1 text-xs text-text-muted hover:text-text"
              >
                <Plus size={12} /> Add item
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
