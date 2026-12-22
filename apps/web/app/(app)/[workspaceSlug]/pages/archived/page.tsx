"use client";

import { use } from "react";
import Link from "next/link";
import { Archive, Loader2 } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePages, pageKeys } from "../../../../../src/hooks/usePages";
import { api } from "../../../../../src/lib/api-client";
import { apiPath } from "../../../../../src/lib/api-path";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import type { PageDTO } from "@axon/shared-types";
import { useToast } from "../../../../../src/components/ui/Toast";

export default function ArchivedPagesPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: pages = [], isLoading } = usePages(workspace?.id, { status: "archived" });
  const qc = useQueryClient();
  const { toast } = useToast();

  const restore = useMutation({
    mutationFn: (page: PageDTO) => api.patch<PageDTO>(apiPath`/pages/${page.id}`, { status: "draft" }),
    onSuccess: (_, page) => {
      if (workspace?.id) void qc.invalidateQueries({ queryKey: pageKeys.list(workspace.id) });
      void qc.invalidateQueries({ queryKey: pageKeys.detail(page.id) });
      toast("success", `“${page.title || "Untitled"}” is back in the pages`);
    },
    onError: (err: Error) => toast("error", err.message),
  });

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <Archive size={18} className="text-warning" />
          <h1 className="text-lg font-semibold text-text">Archived pages</h1>
        </div>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages`}
          className="text-sm text-text-muted hover:text-text no-underline"
        >
          Back to pages
        </Link>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : pages.length === 0 ? (
          <p className="text-sm text-text-muted text-center py-16">No archived pages in this workspace.</p>
        ) : (
          <ul className="space-y-2 max-w-2xl">
            {pages.map((page) => (
              <li
                key={page.id}
                className="flex items-center justify-between gap-3 px-4 py-3 border border-border rounded-lg bg-surface"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-text truncate">{page.title || "Untitled"}</p>
                  <p className="text-xs text-text-muted">Not in the page list, with the pages under it</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/${page.id}`}
                    className="text-xs px-2 py-1 rounded border border-border text-text-muted hover:text-text no-underline"
                  >
                    View
                  </Link>
                  <button
                    type="button"
                    onClick={() => restore.mutate(page)}
                    disabled={restore.isPending}
                    className="text-xs px-2 py-1 rounded bg-accent text-white hover:bg-accent-hover"
                  >
                    Bring back as a draft
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
