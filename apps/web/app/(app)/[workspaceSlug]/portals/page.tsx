"use client";

import { notFound } from "next/navigation";
import { useState, useCallback, use } from "react";
import Link from "next/link";
import { Loader2, Plus, UserCircle, Users, FileText, Search, X } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { usePortals, useCreatePortal } from "../../../../src/hooks/usePortal";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { isFeatureHidden } from "../../../../src/lib/hidden-features";

type PortalItem = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  brandColor: string | null;
  logoUrl: string | null;
  guestCount: number;
  rootPageId: string | null;
  rootPageTitle: string | null;
};

export default function PortalsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  if (isFeatureHidden("guest_portals")) notFound();
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: portals = [], isLoading } = usePortals(workspace?.id) as {
    data: PortalItem[];
    isLoading: boolean;
  };
  const createPortal = useCreatePortal(workspace?.id ?? "");
  const [search, setSearch] = useState("");
  const [showDialog, setShowDialog] = useState(false);
  const [newName, setNewName] = useState("");

  const filtered = portals.filter((p) =>
    p.name.toLowerCase().includes(search.toLowerCase()),
  );

  const handleCreate = useCallback(() => {
    if (!newName.trim()) return;
    createPortal.mutate(
      { name: newName.trim() },
      { onSuccess: () => { setShowDialog(false); setNewName(""); } },
    );
  }, [createPortal, newName]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <UserCircle size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Portals</h1>
        </div>
        <button
          type="button"
          onClick={() => setShowDialog(true)}
          disabled={!workspace?.id}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50"
        >
          <Plus size={14} />
          Create Portal
        </button>
      </div>

      <div className="px-6 pt-4">
        <div className="relative max-w-sm">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            placeholder="Filter portals..."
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
              <UserCircle size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No portals yet</h3>
            <p className="text-sm text-text-muted max-w-md">
              Create a portal to share curated pages with external guests.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((portal) => (
              <Link
                key={portal.id}
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/portals/${portal.id}`}
                className="group border border-border rounded-xl p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors no-underline"
              >
                <div className="flex items-start gap-3 mb-3">
                  <div
                    className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0"
                    style={{ backgroundColor: portal.brandColor ? `${portal.brandColor}20` : "var(--color-accent-10, rgba(124,111,247,0.1))" }}
                  >
                    {portal.logoUrl ? (
                      <img src={portal.logoUrl} alt="" className="w-6 h-6 rounded object-cover" />
                    ) : (
                      <UserCircle size={20} style={{ color: portal.brandColor ?? "var(--color-accent)" }} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-medium text-text truncate">{portal.name}</h3>
                    {portal.description && (
                      <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{portal.description}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 pt-3 border-t border-border text-xs text-text-muted">
                  <div className="flex items-center gap-1">
                    <Users size={12} />
                    <span>{portal.guestCount} guests</span>
                  </div>
                  {portal.rootPageTitle && (
                    <div className="flex items-center gap-1">
                      <FileText size={12} />
                      <span className="truncate">{portal.rootPageTitle}</span>
                    </div>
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
              <h2 className="text-lg font-semibold text-text">New Portal</h2>
              <button type="button" onClick={() => setShowDialog(false)} className="text-text-muted hover:text-text">
                <X size={16} />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">Portal name</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Client Portal"
                className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:border-accent"
                autoFocus
              />
            </div>
            <div className="flex items-center justify-end gap-2 mt-6">
              <button type="button" onClick={() => setShowDialog(false)} className="px-3 py-1.5 text-sm text-text-muted hover:text-text">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreate}
                disabled={!newName.trim() || createPortal.isPending}
                className="flex items-center gap-1.5 px-4 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {createPortal.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
