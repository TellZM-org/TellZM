"use client";

import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import RolesList from "../../../../../src/components/roles/RolesList";

export default function RolesSettingsPage({
  params,
}: {
  params: { workspaceSlug: string };
}) {
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  if (!workspace) {
    return null;
  }

  return (
    <RolesList workspaceId={workspaceId} workspaceSlug={params.workspaceSlug} />
  );
}
