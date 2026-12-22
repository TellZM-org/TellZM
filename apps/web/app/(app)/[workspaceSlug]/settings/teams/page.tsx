"use client";

import { use } from "react";
import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import TeamList from "../../../../../src/components/teams/TeamList";

export default function TeamsSettingsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  if (!workspace) {
    return null;
  }

  return (
    <TeamList workspaceId={workspaceId} workspaceSlug={params.workspaceSlug} />
  );
}
