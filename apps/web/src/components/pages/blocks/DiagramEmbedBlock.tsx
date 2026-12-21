"use client";

import { useEffect, useState } from "react";
import { useWhiteboardScene } from "../../../hooks/useWhiteboards";
import { DrawioEditor } from "../../whiteboard/DrawioEditor";
import { ApiError } from "../../../lib/api-client";

type Props = { whiteboardId: string };

export function DiagramEmbedBlock({ whiteboardId }: Props) {
  const { data: wb, isLoading, error, isFetchedAfterMount } = useWhiteboardScene(whiteboardId);
  const [errorState, setErrorState] = useState<"none" | "deleted" | "denied" | "missing">("none");

  useEffect(() => {
    if (!error) return;
    if (error instanceof ApiError) {
      if (error.code === "WHITEBOARD_DELETED") setErrorState("deleted");
      else if (error.status === 403) setErrorState("denied");
      else setErrorState("missing");
    } else {
      setErrorState("missing");
    }
  }, [error]);

  if (errorState === "deleted") {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center">Source diagram no longer available</div>;
  }
  if (errorState === "denied") {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center">You don't have access to view this content</div>;
  }
  if ((!wb && isLoading) || (wb && !isFetchedAfterMount)) {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center">Loading diagram…</div>;
  }
  if (!wb || errorState === "missing") {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center">Diagram not found</div>;
  }
  if (wb.kind !== "diagram") {
    return <div className="px-3 py-6 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center">This source is a whiteboard. Use a whiteboard-embed block to embed it.</div>;
  }

  // Diagrams embedded on pages are ALWAYS view-only — to edit, open the
  // standalone editor in the workspace Diagrams library.
  const readOnly = true;

  return (
    <div className="relative">
      <div className="flex items-center justify-between mb-1 text-xs text-text-muted">
        <span className="font-medium text-text">{wb.title}</span>
        <span className="italic">view-only · open in Diagrams library to edit</span>
      </div>
      <DrawioEditor whiteboard={wb} readOnly={readOnly} />
    </div>
  );
}
