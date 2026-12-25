"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  FileText, ChevronRight, ChevronDown, Plus, MoreHorizontal,
  Copy, Trash2, FolderInput, Pencil, X, Loader2, Archive,
} from "lucide-react";
import { usePages, useCreatePage, useDeletePage, useMovePage } from "../../hooks/usePages";
import { useIsGuest } from "../../hooks/useWorkspace";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import type { PageDTO } from "@axon/shared-types";

type Props = {
  workspaceId: string;
  workspaceSlug: string;
};

function PageTreeNode({
  page,
  workspaceId,
  workspaceSlug,
  depth,
}: {
  page: PageDTO;
  workspaceId: string;
  workspaceSlug: string;
  depth: number;
}) {
  const companySlug = useCompanySlug();
  const [expanded, setExpanded] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showMoveModal, setShowMoveModal] = useState(false);
  const pathname = usePathname();
  const isActive = pathname?.includes(`/pages/${page.id}`);
  const hasChildren = (page.childPages?.length ?? 0) > 0;

  const createPage = useCreatePage(workspaceId);
  const isGuest = useIsGuest(workspaceId);
  const deletePage = useDeletePage(workspaceId);

  const handleCreate = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      createPage.mutate({ parentPageId: page.id, title: "Untitled" });
      setExpanded(true);
    },
    [createPage, page.id],
  );

  const handleDelete = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (confirm("Delete this page?")) deletePage.mutate(page.id);
      setShowMenu(false);
    },
    [deletePage, page.id],
  );

  const handleOpenMove = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setShowMenu(false);
      setShowMoveModal(true);
    },
    [],
  );

  return (
    <div>
      <div
        className={`group flex items-center gap-1 px-2 py-1 rounded-md text-sm transition-colors ${
          isActive ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"
        }`}
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="p-0.5 flex-shrink-0"
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        ) : (
          <span className="w-5 flex-shrink-0" />
        )}

        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/${page.id}`}
          className="flex items-center gap-1.5 flex-1 min-w-0 no-underline text-inherit"
        >
          <span className="text-sm flex-shrink-0">{page.icon ?? "📄"}</span>
          <span className="truncate">{page.title || "Untitled"}</span>
        </Link>

        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 flex-shrink-0">
          {!isGuest && (
            <button
              type="button"
              onClick={handleCreate}
              className="p-0.5 rounded hover:bg-surface-2 text-text-muted hover:text-text"
              title="New sub-page"
            >
              <Plus size={12} />
            </button>
          )}
          <div className="relative">
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowMenu(!showMenu); }}
              className="p-0.5 rounded hover:bg-surface-2 text-text-muted hover:text-text"
            >
              <MoreHorizontal size={12} />
            </button>
            {showMenu && (
              <div className="absolute right-0 mt-1 w-36 bg-surface border border-border rounded-lg shadow-lg z-50 py-1">
                <button type="button" className="flex items-center gap-2 w-full px-3 py-1 text-xs text-text hover:bg-surface-2" onClick={() => setShowMenu(false)}>
                  <Pencil size={12} /> Rename
                </button>
                {!isGuest && (
                  <button type="button" className="flex items-center gap-2 w-full px-3 py-1 text-xs text-text hover:bg-surface-2" onClick={() => setShowMenu(false)}>
                    <Copy size={12} /> Duplicate
                  </button>
                )}
                <button
                  type="button"
                  className="flex items-center gap-2 w-full px-3 py-1 text-xs text-text hover:bg-surface-2"
                  onClick={handleOpenMove}
                >
                  <FolderInput size={12} /> Move
                </button>
                <div className="border-t border-border my-0.5" />
                <button type="button" className="flex items-center gap-2 w-full px-3 py-1 text-xs text-danger hover:bg-danger/10" onClick={handleDelete}>
                  <Trash2 size={12} /> Delete
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {expanded && page.childPages?.map((child) => (
        <PageTreeNode
          key={child.id}
          page={child}
          workspaceId={workspaceId}
          workspaceSlug={workspaceSlug}
          depth={depth + 1}
        />
      ))}

      {showMoveModal && (
        <MovePageModal
          page={page}
          workspaceId={workspaceId}
          onClose={() => setShowMoveModal(false)}
        />
      )}
    </div>
  );
}

// Centred modal that lets the user pick a new parent for the page from the
// sidebar 'Move' menu item. Self + descendants are filtered out so the tree
// can never become circular. Use the same useMovePage hook the page header
// uses, so sortOrder gets resequenced server-side.
function MovePageModal({
  page,
  workspaceId,
  onClose,
}: {
  page: PageDTO;
  workspaceId: string;
  onClose: () => void;
}) {
  const movePage = useMovePage(page.id);
  const { data: allPages = [] } = usePages(workspaceId);
  const [search, setSearch] = useState("");
  const overlayRef = useRef<HTMLDivElement>(null);

  // Close on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Walk the children-by-parent map starting at this page to gather every
  // descendant — those can't be the new parent.
  const blocked = new Set<string>([page.id]);
  let frontier = [page.id];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const p of allPages) {
      if (p.parentPageId && frontier.includes(p.parentPageId) && !blocked.has(p.id)) {
        blocked.add(p.id);
        next.push(p.id);
      }
    }
    frontier = next;
  }

  const candidates = (allPages as PageDTO[])
    .filter((p) => !blocked.has(p.id))
    .filter((p) =>
      search.trim() === ""
        ? true
        : p.title.toLowerCase().includes(search.trim().toLowerCase()),
    )
    .slice(0, 50);

  const onPick = (parentPageId: string | null) => {
    movePage.mutate(
      { parentPageId },
      { onSuccess: () => onClose() },
    );
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === overlayRef.current) onClose();
      }}
    >
      <div className="w-[480px] max-w-[90vw] max-h-[80vh] flex flex-col bg-surface border border-border rounded-xl shadow-2xl">
        <header className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <FolderInput size={16} className="text-accent" />
            <h3 className="text-sm font-semibold text-text">Move "{page.title || "Untitled"}"</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-surface-2 text-text-muted"
            title="Close"
          >
            <X size={14} />
          </button>
        </header>

        <div className="px-4 py-3 border-b border-border">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoFocus
            placeholder="Search pages…"
            className="w-full text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
          <button
            type="button"
            onClick={() => onPick(null)}
            disabled={movePage.isPending || page.parentPageId === null}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-sm rounded text-text hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <FolderInput size={13} className="text-text-muted" />
            <span className="flex-1 text-left">Top level (no parent)</span>
            {page.parentPageId === null && (
              <span className="text-[10px] text-text-muted">current</span>
            )}
          </button>
          <div className="border-t border-border my-1" />
          {candidates.length === 0 ? (
            <p className="text-xs italic text-text-muted px-3 py-3">No matching pages.</p>
          ) : (
            candidates.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onPick(p.id)}
                disabled={movePage.isPending || page.parentPageId === p.id}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-sm rounded text-text hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span className="text-xs flex-shrink-0">{p.icon ?? "📄"}</span>
                <span className="flex-1 text-left truncate">{p.title || "Untitled"}</span>
                {page.parentPageId === p.id && (
                  <span className="text-[10px] text-text-muted">current</span>
                )}
              </button>
            ))
          )}
        </div>

        <footer className="flex items-center justify-between gap-2 px-4 py-2.5 border-t border-border">
          <div className="text-[11px] text-text-muted">
            {movePage.isPending ? (
              <span className="inline-flex items-center gap-1">
                <Loader2 size={11} className="animate-spin" /> Moving…
              </span>
            ) : movePage.isError ? (
              <span className="text-danger">
                {(movePage.error as Error | null)?.message ?? "Move failed"}
              </span>
            ) : (
              <>Self + descendants are hidden.</>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-xs px-3 py-1 rounded border border-border text-text-muted hover:text-text hover:bg-surface-2"
          >
            Cancel
          </button>
        </footer>
      </div>
    </div>
  );
}

export function PageSidebar({ workspaceId, workspaceSlug }: Props) {
  const companySlug = useCompanySlug();
  const { data: pages = [], isLoading } = usePages(workspaceId, { parentPageId: null, includeChildren: true });
  const createPage = useCreatePage(workspaceId);
  const isGuest = useIsGuest(workspaceId);
  const [isCollapsed, setIsCollapsed] = useState(false);

  const router = useRouter();
  const handleCreate = useCallback(() => {
    createPage.mutate(
      { title: "Untitled" },
      {
        onSuccess: (newPage) => {
          router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/${newPage.id}`);
        },
      },
    );
  }, [createPage, router, companySlug, workspaceSlug]);

  if (isCollapsed) {
    return (
      <aside className="w-10 min-w-10 border-r border-border bg-surface flex flex-col items-center pt-3">
        <button
          type="button"
          onClick={() => setIsCollapsed(false)}
          className="p-1.5 rounded hover:bg-surface-2 text-text-muted"
          title="Expand sidebar"
        >
          <FileText size={16} />
        </button>
      </aside>
    );
  }

  return (
    <aside className="w-56 min-w-56 border-r border-border bg-surface flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
        <button
          type="button"
          onClick={() => setIsCollapsed(true)}
          className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-text-muted hover:text-text"
        >
          <FileText size={14} />
          Pages
        </button>
        {!isGuest && (
          <button
            type="button"
            onClick={handleCreate}
            className="p-0.5 rounded hover:bg-surface-2 text-text-muted hover:text-text"
            title="New page"
          >
            <Plus size={14} />
          </button>
        )}
      </div>

      <div className="px-3 py-2 border-b border-border">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/archived`}
          className="flex items-center gap-1.5 text-xs text-text-muted hover:text-text no-underline"
        >
          <Archive size={12} />
          Archived pages
        </Link>
      </div>

      <div className="flex-1 overflow-y-auto py-1 space-y-0.5">
        {isLoading ? (
          <div className="px-3 py-4 text-xs text-text-muted">Loading...</div>
        ) : pages.length === 0 ? (
          <div className="px-3 py-4 text-xs text-text-muted text-center">
            No pages yet
          </div>
        ) : (
          pages.map((page) => (
            <PageTreeNode
              key={page.id}
              page={page}
              workspaceId={workspaceId}
              workspaceSlug={workspaceSlug}
              depth={0}
            />
          ))
        )}
      </div>
    </aside>
  );
}
