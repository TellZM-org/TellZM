"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Search, FileText, Folder, LayoutGrid, Zap, Users, X, Workflow, HelpCircle } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { HELP_LINKS } from "../../lib/help-links";
import { assignLocation } from "../../lib/navigate";
import { safeLinkHref } from "../../lib/public-page";
import { api } from "../../lib/api-client";
import { DialogContent } from "../ui/DialogContent";

type SearchResult = {
  id: string;
  type: "task" | "project" | "page" | "template" | "action" | "member" | "form-process-instance" | "help";
  title: string;
  subtitle?: string;
  url: string;
};

type Props = {
  workspaceSlug: string;
  workspaceId?: string;
};

const ACTIONS: SearchResult[] = [
  { id: "action-create-task", type: "action", title: "Create task", url: "#create-task" },
  { id: "action-new-project", type: "action", title: "New project", url: "#new-project" },
  { id: "action-settings", type: "action", title: "Open settings", url: "settings" },
  { id: "action-workflows", type: "action", title: "Go to workflows", url: "workflows" },
];

const HELP_RESULTS: SearchResult[] = HELP_LINKS.map((item) => ({
  id: item.id,
  type: "help",
  title: item.title,
  subtitle: item.subtitle,
  url: item.href,
}));

function matchHelpResults(q: string): SearchResult[] {
  const lower = q.trim().toLowerCase();
  if (!lower) return HELP_RESULTS;
  return HELP_LINKS.filter(
    (item) =>
      item.title.toLowerCase().includes(lower) ||
      item.subtitle.toLowerCase().includes(lower) ||
      item.keywords.some((kw) => kw.toLowerCase().includes(lower)),
  ).map((item) => ({
    id: item.id,
    type: "help",
    title: item.title,
    subtitle: item.subtitle,
    url: item.href,
  }));
}

const ICON_MAP = {
  task: FileText,
  project: Folder,
  page: FileText,
  template: LayoutGrid,
  action: Zap,
  member: Users,
  "form-process-instance": Workflow,
  help: HelpCircle,
};

function wsPrefix(companySlug: string, workspaceSlug: string): string {
  return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}`;
}

const RECENT_KEY = "axon-recent-items";

function getRecent(): SearchResult[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as SearchResult[]).slice(0, 5) : [];
  } catch {
    return [];
  }
}

function getDefaultResults(): SearchResult[] {
  const recent = getRecent();
  const recentIds = new Set(recent.map((r) => r.id));
  return [...recent, ...HELP_RESULTS.filter((h) => !recentIds.has(h.id))];
}

function addRecent(item: SearchResult) {
  const current = getRecent().filter((r) => r.id !== item.id);
  localStorage.setItem(RECENT_KEY, JSON.stringify([item, ...current].slice(0, 5)));
}

export function CommandPalette({ workspaceSlug, workspaceId }: Props) {
  const router = useRouter();
  const companySlug = useCompanySlug();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Keyboard shortcut
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setIsOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const matchLocalResults = useCallback((q: string): SearchResult[] => {
    const trimmed = q.trim();
    if (!trimmed) return getDefaultResults();
    const lower = trimmed.toLowerCase();
    const matchingActions = ACTIONS.filter((a) => a.title.toLowerCase().includes(lower));
    return [...matchingActions, ...matchHelpResults(trimmed)];
  }, []);

  // Search
  const doSearch = useCallback(async (q: string, isStale: () => boolean) => {
    if (!q.trim()) {
      if (!isStale()) {
        setResults(getDefaultResults());
        setActiveIndex(0);
      }
      return;
    }

    const items: SearchResult[] = [];
    const prefix = wsPrefix(companySlug, workspaceSlug);

    if (workspaceId) {
      const enc = encodeURIComponent(q);
      const [tasksSettled, projectsSettled, pagesSettled, instancesSettled] = await Promise.allSettled([
        api.get<Array<{ id: string; title: string; projectId: string }>>(
          `/workspaces/${workspaceId}/tasks?search=${enc}&limit=5`,
        ),
        api.get<Array<{ id: string; name: string; slug?: string }>>(
          `/workspaces/${workspaceId}/projects?search=${enc}&limit=5`,
        ),
        api.get<Array<{ id: string; title: string }>>(
          `/workspaces/${workspaceId}/pages/search?query=${enc}&limit=5`,
        ),
        api.get<{
          items: Array<{
            id: string;
            masterName: string;
            templateName: string;
            activeStageLabels: string[];
          }>;
        }>(`/workspaces/${workspaceId}/form-process-instances?search=${enc}&limit=5`),
      ]);

      if (isStale()) return;

      if (tasksSettled.status === "fulfilled") {
        for (const t of tasksSettled.value ?? []) {
          items.push({
            id: t.id,
            type: "task",
            title: t.title,
            subtitle: "Task",
            url: `${prefix}/projects/${t.projectId}/board?taskId=${t.id}`,
          });
        }
      }

      if (projectsSettled.status === "fulfilled") {
        for (const p of projectsSettled.value ?? []) {
          items.push({
            id: p.id,
            type: "project",
            title: p.name,
            url: `${prefix}/projects/${p.slug ?? p.id}/board`,
          });
        }
      }

      if (pagesSettled.status === "fulfilled") {
        for (const p of pagesSettled.value ?? []) {
          items.push({
            id: p.id,
            type: "page",
            title: p.title?.trim() || "Untitled",
            subtitle: "Page",
            url: `${prefix}/pages/${p.id}`,
          });
        }
      }

      if (instancesSettled.status === "fulfilled") {
        for (const i of instancesSettled.value.items ?? []) {
          const stagePart =
            i.activeStageLabels.length > 0 ? ` · ${i.activeStageLabels.join(" / ")}` : "";
          items.push({
            id: i.id,
            type: "form-process-instance",
            title: i.masterName,
            subtitle: `${i.templateName}${stagePart}`,
            url: `${prefix}/processes/instances/${i.id}`,
          });
        }
      }
    }

    items.push(...matchLocalResults(q));

    if (!isStale()) {
      setResults(items);
      setActiveIndex(0);
    }
  }, [workspaceId, workspaceSlug, companySlug, matchLocalResults]);

  // Immediate local filter (actions + help) + debounced server search
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setResults(matchLocalResults(query));
    setActiveIndex(0);
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!query.trim()) return;
    timerRef.current = setTimeout(() => void doSearch(query, () => cancelled), 200);
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query, isOpen, doSearch, matchLocalResults]);

  // Open handler
  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setResults(getDefaultResults());
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  const selectResult = (result: SearchResult) => {
    addRecent(result);
    setIsOpen(false);
    // An action is one of this file's constants, so its own address is used
    // (two are relative, as they always were). Every other address — search
    // results, and recent items read back from localStorage — is checked
    // before it is followed, and an unsafe one does nothing.
    const action = ACTIONS.find((a) => a.id === result.id);
    if (action) {
      if (action.url.startsWith("#")) return; // action placeholder
      assignLocation(action.url);
      return;
    }
    const href = safeLinkHref(result.url);
    if (!href) return;
    if (href.startsWith("/")) {
      router.push(href);
      return;
    }
    assignLocation(href);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (results.length === 0 ? 0 : Math.min(i + 1, results.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && results[activeIndex]) {
      e.preventDefault();
      selectResult(results[activeIndex]);
    }
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={setIsOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <DialogContent
          aria-describedby={undefined}
          className="fixed top-[20%] left-1/2 -translate-x-1/2 w-[560px] rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-2xl z-50 overflow-hidden"
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--color-border)]">
            <Search size={18} className="text-[var(--color-text-muted)]" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Search tasks, projects, actions, help..."
              className="flex-1 bg-transparent text-sm text-[var(--color-text)] placeholder-[var(--color-text-muted)] outline-none"
            />
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close command palette"
              className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] rounded"
            >
              <X size={16} />
            </button>
          </div>

          <div className="max-h-[320px] overflow-y-auto">
            {results.length === 0 && query && (
              <div className="py-8 text-center text-sm text-[var(--color-text-muted)]">No results</div>
            )}
            {results.length === 0 && !query && (
              <div className="py-8 text-center text-sm text-[var(--color-text-muted)]">Type to search or use recent items</div>
            )}
            {results.map((result, i) => {
              const Icon = ICON_MAP[result.type];
              return (
                <button
                  key={result.id}
                  type="button"
                  onClick={() => selectResult(result)}
                  className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${i === activeIndex ? "bg-[var(--color-accent)]/10 text-[var(--color-accent)]" : "text-[var(--color-text)] hover:bg-[var(--color-surface-2)]"}`}
                >
                  <Icon size={16} className={i === activeIndex ? "text-[var(--color-accent)]" : "text-[var(--color-text-muted)]"} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm truncate">{result.title}</p>
                    {result.subtitle && <p className="text-xs text-[var(--color-text-muted)] truncate">{result.subtitle}</p>}
                  </div>
                  <span className="text-[10px] uppercase text-[var(--color-text-muted)]">{result.type}</span>
                </button>
              );
            })}
          </div>

          <div className="px-4 py-2 border-t border-[var(--color-border)] text-xs text-[var(--color-text-muted)] flex gap-4">
            <span><kbd className="px-1 py-0.5 rounded bg-[var(--color-surface-2)] text-[10px]">&#8593;&#8595;</kbd> Navigate</span>
            <span><kbd className="px-1 py-0.5 rounded bg-[var(--color-surface-2)] text-[10px]">&#8629;</kbd> Select</span>
            <span><kbd className="px-1 py-0.5 rounded bg-[var(--color-surface-2)] text-[10px]">esc</kbd> Close</span>
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
