"use client";

import { useState, useCallback, use } from "react";
import Link from "next/link";
import { Loader2, Plus, BookOpen, FileText, Search, X } from "lucide-react";
import { useIsGuest, useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useWikis, useCreateWiki } from "../../../../src/hooks/useWiki";
import { usePages } from "../../../../src/hooks/usePages";
import { errorText } from "../../../../src/lib/api-client";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import type { WikiDTO } from "@axon/shared-types";

export default function WikiListPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: wikis = [], isLoading } = useWikis(workspace?.id) as {
    data: WikiDTO[];
    isLoading: boolean;
  };
  const createWiki = useCreateWiki(workspace?.id ?? "");
  const { data: pages = [] } = usePages(workspace?.id, { includeChildren: true });
  const isGuest = useIsGuest(workspace?.id);
  const [search, setSearch] = useState("");
  const [showDialog, setShowDialog] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [homePageId, setHomePageId] = useState("");

  const filtered = wikis.filter((w) =>
    w.name.toLowerCase().includes(search.toLowerCase()),
  );

  const handleCreate = useCallback(() => {
    if (!newName.trim() || !homePageId) return;
    createWiki.mutate(
      { name: newName.trim(), homePageId, description: newDesc.trim() || undefined },
      { onSuccess: () => { setShowDialog(false); setNewName(""); setNewDesc(""); setHomePageId(""); } },
    );
  }, [createWiki, newName, newDesc, homePageId]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <BookOpen size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Wiki</h1>
        </div>
        {!isGuest && <button
          type="button"
          onClick={() => { createWiki.reset(); setShowDialog(true); }}
          disabled={!workspace?.id}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50"
        >
          <Plus size={14} />
          Create Wiki
        </button>}
      </div>

      <div className="px-6 pt-4">
        <div className="relative max-w-sm">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            placeholder="Filter wikis..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-surface border border-border rounded-lg text-sm text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mb-4">
              <BookOpen size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No wikis yet</h3>
            <p className="text-sm text-text-muted max-w-md">
              Create a wiki to organize knowledge pages with verification and staleness tracking.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((wiki) => (
              <Link
                key={wiki.id}
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/wiki/${wiki.id}`}
                className="group border border-border rounded-xl p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors no-underline"
              >
                <div className="flex items-start gap-3 mb-3">
                  <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center flex-shrink-0">
                    <BookOpen size={20} className="text-accent" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-medium text-text truncate">{wiki.name}</h3>
                    {wiki.description && (
                      <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{wiki.description}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 pt-3 border-t border-border text-xs text-text-muted">
                  <div className="flex items-center gap-1">
                    <FileText size={12} />
                    <span>{wiki.pageCount} pages</span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {showDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setShowDialog(false)}>
          <div className="bg-surface border border-border rounded-2xl w-full max-w-md p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-text">New Wiki</h2>
              <button type="button" onClick={() => setShowDialog(false)} className="text-text-muted hover:text-text">
                <X size={16} />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Wiki name</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Engineering Wiki"
                  className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Description (optional)</label>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Technical documentation and guides"
                  className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Home page</label>
                {pages.length === 0 ? (
                  <p className="text-xs text-text-muted py-2">
                    No pages in this workspace yet. Create a page first — a wiki is anchored to an existing page.
                  </p>
                ) : (
                  <select
                    value={homePageId}
                    onChange={(e) => setHomePageId(e.target.value)}
                    className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                  >
                    <option value="">Select a page…</option>
                    {pages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title?.trim() || "Untitled"}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            {createWiki.error && <p role="alert" className="mt-4 text-sm text-danger">{errorText(createWiki.error, "The wiki was not created. Try again.")}</p>}
            <div className="flex items-center justify-end gap-2 mt-6">
              <button type="button" onClick={() => setShowDialog(false)} className="px-3 py-1.5 text-sm text-text-muted hover:text-text">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreate}
                disabled={!newName.trim() || !homePageId || createWiki.isPending}
                className="flex items-center gap-1.5 px-4 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {createWiki.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
