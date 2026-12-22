"use client";

import { use } from "react";
import Link from "next/link";
import { Loader2, Pin, Clock, FileText, Users, CheckSquare, Home } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import {
  useMyPins,
  useRecentlyVisited,
  useMyPages,
  useSharedPages,
  useAwaitingReview,
} from "../../../../../src/hooks/usePageAnalytics";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { isFeatureHidden } from "../../../../../src/lib/hidden-features";

type HubPage = { id: string; title: string; icon: string | null; date: string | null };

/** The five lists name the same things differently; a pin's own `id` is not the page's. */
type HubRow = {
  id?: string;
  pageId?: string;
  title?: string;
  pageTitle?: string;
  icon?: string | null;
  pageIcon?: string | null;
  lastVisited?: string;
  updatedAt?: string;
};

function hubPages({ data, isLoading }: { data: unknown; isLoading: boolean }) {
  const pages = ((data ?? []) as HubRow[]).map(
    (row): HubPage => ({
      id: row.pageId ?? row.id ?? "",
      title: row.pageTitle || row.title || "Untitled",
      icon: row.pageIcon ?? row.icon ?? null,
      date: row.lastVisited ?? row.updatedAt ?? null,
    }),
  );
  return { pages, isLoading };
}

function HubSection({
  title,
  icon: Icon,
  pages,
  isLoading,
  workspaceSlug,
  emptyText,
}: {
  title: string;
  icon: typeof Pin;
  pages: HubPage[];
  isLoading: boolean;
  workspaceSlug: string;
  emptyText: string;
}) {
  const companySlug = useCompanySlug();
  return (
    <div className="mb-8">
      <div className="flex items-center gap-2 mb-3 px-1">
        <Icon size={14} className="text-text-muted" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-text-muted">{title}</h2>
      </div>
      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 size={16} className="animate-spin text-text-muted" />
        </div>
      ) : pages.length === 0 ? (
        <p className="text-sm text-text-muted py-4 px-1">{emptyText}</p>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-thin">
          {pages.map((page) => (
            <Link
              key={page.id}
              href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/${page.id}`}
              className="flex-shrink-0 w-48 border border-border rounded-xl p-3 hover:border-accent/50 hover:bg-surface-2 transition-colors no-underline"
            >
              <div className="flex items-center gap-2 mb-2">
                {page.icon ? (
                  <span className="text-base">{page.icon}</span>
                ) : (
                  <FileText size={14} className="text-text-muted" />
                )}
                <h3 className="text-sm font-medium text-text truncate">{page.title}</h3>
              </div>
              {page.date && <p className="text-[10px] text-text-muted">{new Date(page.date).toLocaleDateString()}</p>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export default function PagesHubPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const wsId = workspace?.id;

  const pins = hubPages(useMyPins());
  const recent = hubPages(useRecentlyVisited());
  const myPages = hubPages(useMyPages(wsId));
  const shared = hubPages(useSharedPages(wsId));
  const awaiting = hubPages(useAwaitingReview());

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <Home size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Pages Hub</h1>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/analytics`}
            className="text-sm text-text-muted hover:text-text transition-colors no-underline"
          >
            Analytics
          </Link>
          {!isFeatureHidden("page_publish") && (
            <Link
              href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages/publish`}
              className="text-sm text-text-muted hover:text-text transition-colors no-underline"
            >
              Published
            </Link>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <HubSection
          title="My Pinned Pages"
          icon={Pin}
          {...pins}
          workspaceSlug={params.workspaceSlug}
          emptyText="Pin pages for quick access."
        />
        <HubSection
          title="Recently Visited"
          icon={Clock}
          {...recent}
          workspaceSlug={params.workspaceSlug}
          emptyText="Pages you visit will appear here."
        />
        <HubSection
          title="Pages I Own"
          icon={FileText}
          {...myPages}
          workspaceSlug={params.workspaceSlug}
          emptyText="You don't own any pages yet."
        />
        <HubSection
          title="Shared With Me"
          icon={Users}
          {...shared}
          workspaceSlug={params.workspaceSlug}
          emptyText="No pages shared with you."
        />
        <HubSection
          title="Awaiting My Review"
          icon={CheckSquare}
          {...awaiting}
          workspaceSlug={params.workspaceSlug}
          emptyText="No pages need your review."
        />
      </div>
    </div>
  );
}
