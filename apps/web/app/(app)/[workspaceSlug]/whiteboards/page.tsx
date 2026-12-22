"use client";

import { use } from "react";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { WhiteboardLibrary } from "../../../../src/components/whiteboard/WhiteboardLibrary";

type Props = { params: Promise<{ workspaceSlug: string }> };

export default function WhiteboardsLibraryPage(props: Props) {
  const params = use(props.params);
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  if (!workspace) return <div className="p-6 text-sm text-text-muted">Loading workspace…</div>;
  return <WhiteboardLibrary workspaceId={workspace.id} workspaceSlug={params.workspaceSlug} kind="whiteboard" />;
}
