"use client";

import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { WhiteboardLibrary } from "../../../../src/components/whiteboard/WhiteboardLibrary";

type Props = { params: { workspaceSlug: string } };

export default function WhiteboardsLibraryPage({ params }: Props) {
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  if (!workspace) return <div className="p-6 text-sm text-text-muted">Loading workspace…</div>;
  return <WhiteboardLibrary workspaceId={workspace.id} workspaceSlug={params.workspaceSlug} kind="whiteboard" />;
}
