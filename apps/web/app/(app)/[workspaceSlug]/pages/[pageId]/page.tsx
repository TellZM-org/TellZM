"use client";

import { useState, use } from "react";
import { Loader2 } from "lucide-react";
import { usePage } from "../../../../../src/hooks/usePages";
import { useRecordPageView } from "../../../../../src/hooks/usePageAnalytics";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { ApiError } from "../../../../../src/lib/api-client";
import { PageHeader } from "../../../../../src/components/pages/PageHeader";
import { usePageSaveState } from "../../../../../src/components/pages/doc/pageSaveState";
import { LazyPageDocEditor } from "../../../../../src/components/pages/doc/LazyPageDocEditor";
import type { LivePeer } from "../../../../../src/components/pages/doc/PageLiveProvider";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

export default function PageDetailPage(props: { params: Promise<{ workspaceSlug: string; pageId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: page, isLoading, error, isFetchedAfterMount } = usePage(params.pageId);
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  useRecordPageView(page?.id, workspace?.id);
  // What the editor (or the earlier save it waits for) reports; empty until it does, never "Saved" by default.
  const [saveState, setSaveState] = usePageSaveState(params.pageId);
  // Who else is on the page while it is edited live; empty otherwise.
  const [peers, setPeers] = useState<LivePeer[]>([]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  // A later read that fails keeps the page on the screen: its editor holds the live document, and text that may not
  // be stored yet (spec 079). That is a read refused because the sign-in ended (T101: the editor says the session
  // ended), and a read that got no answer at all: the network, or an API that is restarting (T084, fourth round: a
  // tab that reconnects to the stopping process reads every query again, those reads fail, and "Page not found"
  // here took the editor away, with what the person was typing). Only the server's own answer that the page is not
  // there for this person takes it away.
  const refused = error instanceof ApiError && (error.status === 404 || error.status === 403);
  if (!page || refused) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-text-muted">Page not found</p>
      </div>
    );
  }

  const breadcrumbs = [
    { label: "Pages", href: `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/pages` },
    { label: page.title || "Untitled" },
  ];

  // The page opens ready to edit for an editor (spec 079): no Edit button, saving is automatic.
  const canEdit = page.canEdit === true;

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <PageHeader
        page={page}
        workspaceSlug={params.workspaceSlug}
        breadcrumbs={breadcrumbs}
        readOnly={!canEdit}
        saveState={saveState ?? undefined}
        peers={peers}
      />
      {/* Live when the realtime flag, the socket and the server allow it; otherwise REST: the editor builds itself
          from one fresh answer and decides what a later answer changes (PageDocEditor.tsx). Its code is loaded on
          demand; meanwhile the page's text is shown in its place, read-only (T100). */}
      <LazyPageDocEditor page={page} fresh={isFetchedAfterMount} mode="live" onSaveState={setSaveState} onPeers={setPeers} />
    </div>
  );
}
