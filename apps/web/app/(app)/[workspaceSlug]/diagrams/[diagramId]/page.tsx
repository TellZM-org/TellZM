"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useState } from "react";
import { useRef } from "react";
import { ArrowLeft, Save, Share2, UserCheck, Image as ImageIcon } from "lucide-react";
import { useWhiteboardScene, useUpdateWhiteboardTitle } from "../../../../../src/hooks/useWhiteboards";
import { DrawioEditor } from "../../../../../src/components/whiteboard/DrawioEditor";
import { WhiteboardShareDialog } from "../../../../../src/components/whiteboard/WhiteboardShareDialog";
import { useLayoutStore } from "../../../../../src/stores/layout.store";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { TransferOwnershipDialog } from "../../../../../src/components/whiteboard/TransferOwnershipDialog";
import { useMe } from "../../../../../src/hooks/useWorkspace";

type Props = { params: Promise<{ workspaceSlug: string; diagramId: string }> };

type SaveState = "saved" | "saving" | "unsaved";

const SAVE_LABELS: Record<SaveState, string> = {
  saved: "Saved",
  saving: "Saving…",
  unsaved: "Unsaved",
};

export default function DiagramDetailPage(props: Props) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: wb, isLoading, error, isFetchedAfterMount } = useWhiteboardScene(params.diagramId);
  const updateTitle = useUpdateWhiteboardTitle(params.diagramId);
  const router = useRouter();
  const setFullScreen = useLayoutStore((s) => s.setFullScreen);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  // 063 FR-016 — transfer is reachable from the item itself, not only the
  // library. Offered to the OWNER only: the API refuses anyone else, and a
  // button that always 403s is worse than no button.
  const [transferOpen, setTransferOpen] = useState(false);
  const { data: me } = useMe();
  const captureHandle = useRef<null | (() => Promise<void>)>(null);

  // Hide the global Sidebar + TopBar while editing a diagram so the canvas
  // gets the entire viewport. The page header below is the only chrome.
  useEffect(() => {
    setFullScreen(true);
    return () => setFullScreen(false);
  }, [setFullScreen]);

  // If somebody opens this URL but the row is actually a whiteboard, redirect.
  useEffect(() => {
    if (wb && wb.kind !== "diagram") {
      router.replace(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/whiteboards/${wb.id}`);
    }
  }, [wb, params.workspaceSlug, router]);

  if (error && !wb) {
    return (
      <div className="p-6 text-sm text-danger">
        Diagram not found or you don't have access.
        <div className="mt-2">
          <Link href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/diagrams`} className="text-accent">
            ← Back to library
          </Link>
        </div>
      </div>
    );
  }
  if (!wb || !isFetchedAfterMount) {
    return <div className="p-6 text-sm text-text-muted">Loading diagram…</div>;
  }

  const readOnly = wb.callerAccess !== "EDIT";

  const commitTitle = async () => {
    setEditingTitle(false);
    if (titleDraft.trim() && titleDraft.trim() !== wb.title) {
      await updateTitle.mutateAsync(titleDraft.trim());
    }
  };

  return (
    <div className="flex flex-col h-screen bg-white">
      {/* Slim chrome bar — back button on the left, title + save state on
          the right. Styled to read as a continuous strip with drawio's own
          menubar below. */}
      <header className="flex items-center justify-between gap-2 h-9 px-2 border-b border-border bg-surface text-text shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/diagrams`}
            className="p-1 rounded hover:bg-surface-2 text-text-muted hover:text-text"
            title="Back to library"
          >
            <ArrowLeft size={14} />
          </Link>
          {editingTitle ? (
            <input
              type="text"
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitTitle();
                if (e.key === "Escape") setEditingTitle(false);
              }}
              className="px-1.5 py-0.5 bg-surface-2 border border-border rounded text-xs font-medium text-text min-w-[160px] max-w-[320px]"
            />
          ) : (
            <button
              type="button"
              disabled={readOnly}
              onClick={() => {
                setTitleDraft(wb.title);
                setEditingTitle(true);
              }}
              className="text-xs font-medium text-text truncate text-left hover:bg-surface-2 px-2 py-0.5 rounded max-w-[280px] disabled:cursor-default disabled:hover:bg-transparent"
              title={wb.title}
            >
              {wb.title}
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <span
            className={`flex items-center gap-1 text-[10px] px-1.5 ${
              saveState === "saving" ? "text-warning" : saveState === "unsaved" ? "text-danger" : "text-success"
            }`}
            title={SAVE_LABELS[saveState]}
          >
            <Save size={10} />
            {SAVE_LABELS[saveState]}
          </span>
          {!readOnly && (
            <button
              type="button"
              onClick={() => void captureHandle.current?.()}
              className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-surface-2 text-text-muted hover:text-text"
              title="Capture thumbnail"
            >
              <ImageIcon size={12} />
              <span className="hidden sm:inline">Capture</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-surface-2 text-text-muted hover:text-text"
            title="Share"
          >
            <Share2 size={12} />
            <span className="hidden sm:inline">Share</span>
          </button>
          {me?.id === wb.ownerId && (
            <button
              type="button"
              onClick={() => setTransferOpen(true)}
              className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-surface-2 text-text-muted hover:text-text"
              title="Transfer ownership"
            >
              <UserCheck size={12} />
              <span className="hidden sm:inline">Transfer</span>
            </button>
          )}
        </div>
      </header>
      <div className="flex-1 min-h-0">
        <DrawioEditor whiteboard={wb} readOnly={readOnly} onSaveStateChange={setSaveState} fillHeight captureHandle={captureHandle} />
      </div>
      <WhiteboardShareDialog whiteboard={wb} open={shareOpen} onClose={() => setShareOpen(false)} />
      {transferOpen && (
        <TransferOwnershipDialog
          workspaceId={wb.workspaceId}
          kind="whiteboard"
          id={wb.id}
          title={wb.title}
          currentOwnerId={wb.ownerId}
          onClose={() => setTransferOpen(false)}
        />
      )}
    </div>
  );
}
