"use client";

import { useState, useCallback, use } from "react";
import Link from "next/link";
import { Loader2, Plus, FileText, LayoutTemplate, Search, X } from "lucide-react";
import { useIsGuest, useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { usePageTemplates, useCreateTemplate } from "../../../../src/hooks/usePageTemplates";
import { useEditablePages } from "../../../../src/hooks/usePages";
import { errorText } from "../../../../src/lib/api-client";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";

type TemplateItem = {
  id: string;
  name: string;
  description: string | null;
  category: { id: string; name: string; slug: string } | null;
  locale: string | null;
  installCount: number;
  icon: string | null;
};

export default function PageTemplatesPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: templates = [], isLoading } = usePageTemplates(workspace?.id) as {
    data: TemplateItem[];
    isLoading: boolean;
  };
  const createTemplate = useCreateTemplate(workspace?.id ?? "");
  const isGuest = useIsGuest(workspace?.id);
  const [search, setSearch] = useState("");
  const [showDialog, setShowDialog] = useState(false);
  const pages = useEditablePages(workspace?.id, showDialog);
  const [newName, setNewName] = useState("");
  const [selectedPageId, setSelectedPageId] = useState("");

  const filtered = templates.filter((t) =>
    t.name.toLowerCase().includes(search.toLowerCase()),
  );

  const handleCreate = useCallback(() => {
    if (!newName.trim() || !selectedPageId) return;
    createTemplate.mutate(
      { name: newName.trim(), sourcePageId: selectedPageId },
      { onSuccess: () => { setShowDialog(false); setNewName(""); setSelectedPageId(""); } },
    );
  }, [createTemplate, newName, selectedPageId]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-semibold text-text">Templates</h1>
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/templates/gallery`}
            className="text-sm text-text-muted hover:text-text transition-colors no-underline"
          >
            Gallery
          </Link>
        </div>
        {!isGuest && <button
          type="button"
          onClick={() => { createTemplate.reset(); setShowDialog(true); }}
          disabled={!workspace?.id}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50"
        >
          <Plus size={14} />
          New Template
        </button>}
      </div>

      <div className="px-6 pt-4">
        <div className="relative max-w-sm">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            placeholder="Filter by name..."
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
              <LayoutTemplate size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No templates yet</h3>
            <p className="text-sm text-text-muted max-w-md">
              Create a template from an existing page to reuse its structure across your workspace.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((template) => (
              <Link
                key={template.id}
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/templates/${template.id}`}
                className="group border border-border rounded-xl p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors no-underline"
              >
                <div className="flex items-start gap-3 mb-3">
                  <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center flex-shrink-0">
                    {template.icon ? (
                      <span className="text-xl">{template.icon}</span>
                    ) : (
                      <FileText size={20} className="text-accent" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-medium text-text truncate">{template.name}</h3>
                    {template.description && (
                      <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{template.description}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-3 border-t border-border text-xs text-text-muted">
                  {template.category && (
                    <span className="bg-surface-2 px-2 py-0.5 rounded-full uppercase tracking-wider text-[10px]">
                      {template.category.name}
                    </span>
                  )}
                  <span>{template.installCount ?? 0} installs</span>
                  {template.locale && (
                    <span className="ml-auto bg-surface-2 px-2 py-0.5 rounded-full">{template.locale}</span>
                  )}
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
              <h2 className="text-lg font-semibold text-text">New Template</h2>
              <button type="button" onClick={() => setShowDialog(false)} className="text-text-muted hover:text-text">
                <X size={16} />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label htmlFor="template-name" className="block text-xs font-medium text-text-muted mb-1">Template name</label>
                <input
                  id="template-name"
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="My Template"
                  className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                  autoFocus
                />
              </div>
              <div>
                <label htmlFor="template-page" className="block text-xs font-medium text-text-muted mb-1">Made from page</label>
                <select
                  id="template-page"
                  aria-describedby="template-page-hint"
                  value={selectedPageId}
                  onChange={(e) => setSelectedPageId(e.target.value)}
                  className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                >
                  <option value="">{pages.isLoading ? "Loading…" : "Select a page…"}</option>
                  {pages.data?.items.map((p) => (
                    <option key={p.id} value={p.id}>{p.title || "Untitled"}</option>
                  ))}
                </select>
                <p id="template-page-hint" className="mt-1.5 text-xs text-text-muted">
                  {pages.data?.items.length === 0
                    ? "There is no page here that you may edit. Create one first, then make a template from it."
                    : "Everybody in the workspace gets its contents, so the list has only pages that you may edit."}
                </p>
                {pages.error && <p role="alert" className="mt-1.5 text-xs text-danger">{errorText(pages.error, "The pages could not be loaded. Try again.")}</p>}
              </div>
            </div>
            {createTemplate.error && (
              <p role="alert" className="mt-4 text-sm text-danger">{errorText(createTemplate.error, "The template was not created. Try again.")}</p>
            )}
            <div className="flex items-center justify-end gap-2 mt-6">
              <button type="button" onClick={() => setShowDialog(false)} className="px-3 py-1.5 text-sm text-text-muted hover:text-text">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreate}
                disabled={!newName.trim() || !selectedPageId || createTemplate.isPending}
                className="flex items-center gap-1.5 px-4 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {createTemplate.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
