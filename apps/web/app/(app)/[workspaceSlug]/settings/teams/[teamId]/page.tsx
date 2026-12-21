"use client";

import { useWorkspaces } from "../../../../../../src/hooks/useWorkspace";
import TeamDetail from "../../../../../../src/components/teams/TeamDetail";

export default function TeamDetailPage({
  params,
}: {
  params: { workspaceSlug: string; teamId: string };
}) {
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  if (!workspace) {
    return null;
  }

  return (
    <TeamDetail
      teamId={params.teamId}
      workspaceId={workspaceId}
      workspaceSlug={params.workspaceSlug}
    />
  );
}
