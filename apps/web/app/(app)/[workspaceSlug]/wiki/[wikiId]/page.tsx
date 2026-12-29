"use client";

import { useState, use } from "react";
import Link from "next/link";
import {
  Loader2, Plus, BookOpen, FileText, CheckCircle2, AlertTriangle,
  Clock, ShieldCheck, Search, X,
} from "lucide-react";
import { useIsGuest, useMe, useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useWiki, useAddWikiPage, useVerifyWikiPage, useWikiStaleness } from "../../../../../src/hooks/useWiki";
import { usePages, useCreatePage } from "../../../../../src/hooks/usePages";
import { Refused } from "../../../../../src/components/access/ViewOnly";
import { errorText } from "../../../../../src/lib/api-client";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import type { WikiDetailDTO, WikiPageDTO } from "@axon/shared-types";

const NOT_YOURS = "Only the person who made this wiki, an owner or an admin can change it.";

export default function WikiDetailPage(props: { params: Promise<{ workspaceSlug: string; wikiId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: wiki, isLoading } = useWiki(params.wikiId) as {
    data: WikiDetailDTO | undefined;
    isLoading: boolean;
  };
  const staleness = useWikiStaleness(params.wikiId);
  const addPage = useAddWikiPage(params.wikiId);
  const verifyPage = useVerifyWikiPage(params.wikiId);
  const { data: allPages = [] } = usePages(workspace?.id, { includeChildren: true });
  const isGuest = useIsGuest(workspace?.id);
  const { data: me } = useMe();
  // The server says whether this person may change the wiki. The expert of a page may verify that page all the same.
  const refused = wiki?.mayChange === false ? NOT_YOURS : undefined;
  const verifyRefused = (page: WikiPageDTO) => (me !== undefined && page.expertOwnerId === me.id ? undefined : refused);
  const createPage = useCreatePage(workspace?.id ?? "");
  const [search, setSearch] = useState("");
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [addMode, setAddMode] = useState<"existing" | "new">("existing");
  const [selectedPageId, setSelectedPageId] = useState("");
  const [newPageTitle, setNewPageTitle] = useState("");

  const filteredPages = (wiki?.pages ?? []).filter((p: WikiPageDTO) =>
    p.pageTitle.toLowerCase().includes(search.toLowerCase()),
  );

  const inWikiPageIds = new Set((wiki?.pages ?? []).map((p) => p.pageId));
  const availablePages = allPages.filter((p) => !inWikiPageIds.has(p.id));

  const isSubmitting = addPage.isPending || createPage.isPending;

  const closeAddDialog = () => {
    setShowAddDialog(false);
    setSelectedPageId("");
    setNewPageTitle("");
    setAddMode("existing");
  };

  const handleAddPage = async () => {
    let pageId = selectedPageId;
    if (addMode === "new") {
      if (!newPageTitle.trim()) return;
      // A refusal is shown in the dialog.
      const created = await createPage.mutateAsync({ title: newPageTitle.trim() }).catch(() => null);
      pageId = created?.id ?? "";
    }
    if (!pageId) return;
    addPage.mutate({ pageId }, { onSuccess: closeAddDialog });
  };

  const stalePages = (staleness.data ?? []) as unknown[];
  const staleCount = stalePages.length;
  const verifiedCount = (wiki?.pages ?? []).filter((p) => p.verified).length;
  const totalCount = wiki?.pages.length ?? 0;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3">
            <Link
              href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/wiki`}
              className="text-text-muted hover:text-text transition-colors no-underline text-sm"
            >
              Wiki
            </Link>
            <span className="text-text-muted">/</span>
            <h1 className="text-lg font-semibold text-text truncate">
              {isLoading ? "..." : wiki?.name ?? "Wiki"}
            </h1>
          </div>
          {wiki?.description && (
            <p className="text-sm text-text-muted mt-1">{wiki.description}</p>
          )}
        </div>
        {!isGuest && (
          <Refused reason={refused}><button
            type="button"
            onClick={() => { addPage.reset(); createPage.reset(); setShowAddDialog(true); }}
            disabled={!workspace?.id || refused !== undefined}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50"
          >
            <Plus size={14} />
            Add Page
          </button></Refused>
        )}
      </div>

      {/* Stats bar */}
      <div className="px-6 py-3 border-b border-border flex items-center gap-6 text-xs text-text-muted">
        <div className="flex items-center gap-1">
          <FileText size={12} />
          <span>{totalCount} pages</span>
        </div>
        <div className="flex items-center gap-1 text-success">
          <CheckCircle2 size={12} />
          <span>{verifiedCount} verified</span>
        </div>
        {staleCount > 0 && (
          <div className="flex items-center gap-1 text-warning">
            <AlertTriangle size={12} />
            <span>{staleCount} stale</span>
          </div>
        )}
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* TOC sidebar */}
        <aside className="w-56 border-r border-border overflow-y-auto p-3 hidden lg:block">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-2 px-2">
            Contents
          </h3>
          <div className="space-y-0.5">
            {(wiki?.pages ?? [])
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((page) => (
                <Link
                  key={page.id}
                  href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/${page.pageId}`}
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-text-muted hover:text-text hover:bg-surface-2 transition-colors no-underline"
                >
                  <span className="truncate flex-1">{page.pageTitle || "Untitled"}</span>
                  {page.verified && <ShieldCheck size={12} className="text-success flex-shrink-0" />}
                </Link>
              ))}
          </div>
        </aside>

        {/* Main content */}
        <div className="flex-1 overflow-y-auto">
          <div className="px-6 pt-4">
            <div className="relative max-w-sm">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                type="text"
                placeholder="Filter pages..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-surface border border-border rounded-lg text-sm text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          <div className="p-6">
            {verifyPage.error && (
              <p role="alert" className="mb-4 text-sm text-danger">{errorText(verifyPage.error, "The page was not verified. Try again.")}</p>
            )}
            {isLoading ? (
              <div className="flex items-center justify-center py-20">
                <Loader2 size={24} className="animate-spin text-text-muted" />
              </div>
            ) : filteredPages.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mb-4">
                  <BookOpen size={24} className="text-text-muted" />
                </div>
                <h3 className="text-sm font-medium text-text mb-1">No pages in this wiki</h3>
                <p className="text-sm text-text-muted max-w-md">
                  Add pages to build your knowledge base.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredPages.map((page) => (
                  <div
                    key={page.id}
                    className="flex items-center gap-4 border border-border rounded-xl p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors"
                  >
                    <div className="flex-1 min-w-0">
                      <Link
                        href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/${page.pageId}`}
                        className="text-sm font-medium text-text hover:text-accent transition-colors no-underline"
                      >
                        {page.pageTitle || "Untitled"}
                      </Link>
                    </div>
                    <div className="flex items-center gap-2">
                      {page.verified ? (
                        <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-success/10 text-success">
                          <CheckCircle2 size={10} /> Verified
                        </span>
                      ) : page.isStale ? (
                        <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-warning/10 text-warning">
                          <AlertTriangle size={10} /> Stale
                        </span>
                      ) : null}
                    </div>
                    {page.lastReviewedAt && (
                      <div className="flex items-center gap-1 text-xs text-text-muted">
                        <Clock size={12} />
                        <span>{new Date(page.lastReviewedAt).toLocaleDateString()}</span>
                      </div>
                    )}
                    {!page.verified && !isGuest && (
                      <Refused reason={verifyRefused(page)}><button
                        type="button"
                        onClick={() => verifyPage.mutate(page.id)}
                        disabled={verifyPage.isPending || verifyRefused(page) !== undefined}
                        className="flex items-center gap-1 px-2 py-1 text-xs bg-surface-2 text-text-muted hover:text-success hover:bg-success/10 rounded-md transition-colors disabled:opacity-50"
                      >
                        <ShieldCheck size={12} />
                        Verify
                      </button></Refused>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {showAddDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={closeAddDialog}>
          <div className="bg-surface border border-border rounded-2xl w-full max-w-md p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-text">Add Page to Wiki</h2>
              <button type="button" onClick={closeAddDialog} className="text-text-muted hover:text-text">
                <X size={16} />
              </button>
            </div>

            {/* Mode toggle */}
            <div className="flex gap-1 mb-4 p-1 bg-bg rounded-lg border border-border">
              <button
                type="button"
                onClick={() => setAddMode("existing")}
                className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  addMode === "existing" ? "bg-surface-2 text-text" : "text-text-muted hover:text-text"
                }`}
              >
                Add existing
              </button>
              <button
                type="button"
                onClick={() => setAddMode("new")}
                className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  addMode === "new" ? "bg-surface-2 text-text" : "text-text-muted hover:text-text"
                }`}
              >
                Create new
              </button>
            </div>

            {addMode === "existing" ? (
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">Page</label>
                {availablePages.length === 0 ? (
                  <p className="text-xs text-text-muted py-2">
                    {allPages.length === 0
                      ? "No pages in this workspace yet. Switch to “Create new” to make one."
                      : "All pages in this workspace are already in this wiki. Switch to “Create new” to add another."}
                  </p>
                ) : (
                  <select
                    value={selectedPageId}
                    onChange={(e) => setSelectedPageId(e.target.value)}
                    className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                  >
                    <option value="">Select a page…</option>
                    {availablePages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title?.trim() || "Untitled"}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-text-muted mb-1">New page title</label>
                <input
                  type="text"
                  value={newPageTitle}
                  onChange={(e) => setNewPageTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") void handleAddPage(); }}
                  placeholder="Getting Started"
                  className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                  autoFocus
                />
                <p className="text-xs text-text-muted mt-1.5">
                  Creates a new page in this workspace and adds it to the wiki.
                </p>
              </div>
            )}

            {(createPage.error ?? addPage.error) && (
              <p role="alert" className="mt-4 text-sm text-danger">{errorText(createPage.error ?? addPage.error, "The page was not added. Try again.")}</p>
            )}
            <div className="flex items-center justify-end gap-2 mt-6">
              <button type="button" onClick={closeAddDialog} className="px-3 py-1.5 text-sm text-text-muted hover:text-text">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleAddPage()}
                disabled={isSubmitting || (addMode === "existing" ? !selectedPageId : !newPageTitle.trim())}
                className="flex items-center gap-1.5 px-4 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {isSubmitting ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                {addMode === "new" ? "Create & Add" : "Add"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
