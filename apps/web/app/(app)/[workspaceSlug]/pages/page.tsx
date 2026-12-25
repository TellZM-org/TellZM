"use client";

import Link from "next/link";
import { Loader2, FileText, Plus } from "lucide-react";
import { usePages, useCreatePage } from "../../../../src/hooks/usePages";
import { useIsGuest, useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useRouter } from "next/navigation";
import { useCallback, use } from "react";
import { formatDistanceToNow } from "date-fns";
import type { PageDTO } from "@axon/shared-types";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";

export default function PagesIndexPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: pages = [], isLoading } = usePages(workspace?.id);
  const isGuest = useIsGuest(workspace?.id);
  const createPage = useCreatePage(workspace?.id ?? "");
  const router = useRouter();

  const handleCreate = useCallback(() => {
    createPage.mutate(
      { title: "Untitled" },
      {
        onSuccess: (newPage) => {
          router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/${newPage.id}`);
        },
      },
    );
  }, [createPage, router, params.workspaceSlug]);

  // Sort by updatedAt descending
  const sorted = [...pages].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold text-text">Pages</h1>
        {!isGuest && (
          <button
            type="button"
            data-guide="new-page"
            onClick={handleCreate}
            disabled={!workspace?.id}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50"
          >
            <Plus size={14} />
            New Page
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : sorted.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mb-4">
              <FileText size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No pages yet</h3>
            <p className="text-sm text-text-muted max-w-md">
              Create your first page to start writing and organizing content.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {sorted.map((page: PageDTO) => (
              <Link
                key={page.id}
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/${page.id}`}
                className="group border border-border rounded-xl p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors no-underline"
              >
                <div className="flex items-start gap-3 mb-3">
                  <span className="text-2xl flex-shrink-0">{page.icon ?? "📄"}</span>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-medium text-text truncate">
                      {page.title || "Untitled"}
                    </h3>
                    <p className="text-xs text-text-muted mt-0.5">
                      {page.ownerName && `${page.ownerName} · `}
                      {formatDistanceToNow(new Date(page.updatedAt), { addSuffix: true })}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-3 border-t border-border text-xs text-text-muted">
                  <span className="capitalize">{page.status}</span>
                  {(page.childPages?.length ?? 0) > 0 && (
                    <span className="ml-auto">{page.childPages!.length} sub-pages</span>
                  )}
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
