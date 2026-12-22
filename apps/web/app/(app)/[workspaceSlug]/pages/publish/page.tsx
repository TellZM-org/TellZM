"use client";

import { notFound } from "next/navigation";
import { useState, use } from "react";
import Link from "next/link";
import { Loader2, Plus, Globe, ExternalLink, Eye, EyeOff, Clock, Search } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { usePublishedPages, useUnpublishPage } from "../../../../../src/hooks/usePublishing";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { buildPublicPagePath } from "../../../../../src/lib/public-page";
import { isFeatureHidden } from "../../../../../src/lib/hidden-features";

type PublishedPage = {
  id: string;
  pageId: string;
  pageTitle?: string;
  seoTitle?: string | null;
  slug: string;
  mode: "live" | "snapshot";
  status?: "active" | "expired" | "draft";
  isActive?: boolean;
  expiresAt: string | null;
};

function displayTitle(page: PublishedPage): string {
  return page.pageTitle?.trim() || page.seoTitle?.trim() || page.slug;
}

function displayStatus(page: PublishedPage): "active" | "expired" | "draft" {
  if (page.status) return page.status;
  if (page.expiresAt && new Date(page.expiresAt) < new Date()) return "expired";
  if (page.isActive === false) return "draft";
  return "active";
}

export default function PublishPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  if (isFeatureHidden("page_publish")) notFound();
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: pages = [], isLoading } = usePublishedPages(workspace?.id) as {
    data: PublishedPage[];
    isLoading: boolean;
  };
  const unpublish = useUnpublishPage(workspace?.id ?? "");
  const [search, setSearch] = useState("");

  const filtered = pages.filter((p) =>
    displayTitle(p).toLowerCase().includes(search.toLowerCase()),
  );

  const modeBadge = (mode: string) => (
    <span
      className={`text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full ${
        mode === "live"
          ? "bg-success/10 text-success"
          : "bg-info/10 text-info"
      }`}
    >
      {mode}
    </span>
  );

  const statusBadge = (status: string) => (
    <span
      className={`text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full ${
        status === "active"
          ? "bg-success/10 text-success"
          : status === "expired"
            ? "bg-danger/10 text-danger"
            : "bg-surface-2 text-text-muted"
      }`}
    >
      {status}
    </span>
  );

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <Globe size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Published Pages</h1>
        </div>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages`}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors no-underline"
        >
          <Plus size={14} />
          Publish New
        </Link>
      </div>

      <div className="px-6 pt-4">
        <div className="relative max-w-sm">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            placeholder="Filter published pages..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-surface border border-border rounded-lg text-sm text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {unpublish.isError && (
          <p className="mb-4 text-sm text-danger" role="alert">
            {unpublish.error instanceof Error
              ? unpublish.error.message
              : "Failed to unpublish page."}
          </p>
        )}
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mb-4">
              <Globe size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No published pages</h3>
            <p className="text-sm text-text-muted max-w-md">
              Publish a page to share it publicly via a unique URL.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((page) => {
              const title = displayTitle(page);
              const status = displayStatus(page);
              const publicHref = buildPublicPagePath(params.workspaceSlug, page.slug);
              return (
                <div
                  key={page.id}
                  className="flex items-center gap-4 border border-border rounded-xl p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors"
                >
                  <div className="flex-1 min-w-0">
                    <h3 className="text-sm font-medium text-text truncate">{title}</h3>
                    <p className="text-xs text-text-muted mt-0.5 truncate">{publicHref}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {modeBadge(page.mode)}
                    {statusBadge(status)}
                  </div>
                  {page.expiresAt && (
                    <div className="flex items-center gap-1 text-xs text-text-muted">
                      <Clock size={12} />
                      <span>{new Date(page.expiresAt).toLocaleDateString()}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1">
                    <a
                      href={publicHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      title="View public page"
                      aria-label={`View public page ${title}`}
                    >
                      <ExternalLink size={14} />
                    </a>
                    <Link
                      href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/${page.pageId}`}
                      className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      title="Edit page"
                      aria-label={`Edit page ${title}`}
                    >
                      <Eye size={14} />
                    </Link>
                    <button
                      type="button"
                      onClick={() => unpublish.mutate(page.id)}
                      disabled={unpublish.isPending}
                      className="p-1.5 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      title="Unpublish"
                      aria-label={`Unpublish ${title}`}
                    >
                      {unpublish.isPending ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <EyeOff size={14} />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
