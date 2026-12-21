"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { ArrowUpRight, Search, X } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";

type SearchResult = {
  id: string;
  title: string;
  status: string;
};

type MoveSubtaskMenuProps = {
  subtaskId: string;
  projectId: string;
  onMoved: () => void;
};

export function MoveSubtaskMenu({ subtaskId, projectId, onMoved }: MoveSubtaskMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const queryClient = useQueryClient();
  const menuRef = useRef<HTMLDivElement>(null);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reparent = useMutation({
    mutationFn: (parentTaskId: string | null) =>
      api.patch(`/tasks/${subtaskId}`, { parentTaskId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["task"] });
      onMoved();
      setIsOpen(false);
    },
  });

  const searchTasks = useCallback(
    async (query: string) => {
      if (!query.trim()) {
        setResults([]);
        return;
      }
      setIsSearching(true);
      try {
        const data = await api.get<SearchResult[]>(
          `/projects/${projectId}/tasks?search=${encodeURIComponent(query)}&limit=10`,
        );
        // Filter out the subtask itself
        setResults(data.filter((t) => t.id !== subtaskId));
      } catch {
        setResults([]);
      } finally {
        setIsSearching(false);
      }
    },
    [projectId, subtaskId],
  );

  // Debounced search
  useEffect(() => {
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    searchTimeoutRef.current = setTimeout(() => {
      void searchTasks(searchQuery);
    }, 300);
    return () => {
      if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    };
  }, [searchQuery, searchTasks]);

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [isOpen]);

  return (
    <div className="relative" ref={menuRef}>
      <button
        onClick={() => setIsOpen((v) => !v)}
        className="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-text rounded hover:bg-surface-2 transition-opacity"
        title="Move subtask"
      >
        <ArrowUpRight size={14} />
      </button>

      {isOpen && (
        <div className="absolute right-0 top-6 z-50 w-64 bg-surface border border-border rounded-lg shadow-xl overflow-hidden">
          {/* Make top-level */}
          <button
            onClick={() => reparent.mutate(null)}
            disabled={reparent.isPending}
            className="w-full text-left px-3 py-2 text-sm text-text hover:bg-surface-2 border-b border-border transition-colors disabled:opacity-50"
          >
            Make top-level task
          </button>

          {/* Search */}
          <div className="p-2 border-b border-border">
            <div className="relative">
              <Search
                size={14}
                className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search parent task..."
                autoFocus
                className="w-full pl-7 pr-7 py-1.5 text-sm bg-surface-2 border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          {/* Results */}
          <div className="max-h-48 overflow-y-auto">
            {isSearching && (
              <div className="px-3 py-2 text-xs text-text-muted">
                Searching...
              </div>
            )}

            {!isSearching && results.length === 0 && searchQuery.trim() && (
              <div className="px-3 py-2 text-xs text-text-muted">
                No tasks found
              </div>
            )}

            {!isSearching && !searchQuery.trim() && (
              <div className="px-3 py-2 text-xs text-text-muted">
                Type to search for a parent task
              </div>
            )}

            {results.map((task) => (
              <button
                key={task.id}
                onClick={() => reparent.mutate(task.id)}
                disabled={reparent.isPending}
                className="w-full text-left px-3 py-2 text-sm text-text hover:bg-surface-2 flex items-center gap-2 transition-colors disabled:opacity-50"
              >
                <span className="truncate flex-1">{task.title}</span>
                <span className="text-[10px] text-text-muted shrink-0">
                  {task.status.replace("_", " ")}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
