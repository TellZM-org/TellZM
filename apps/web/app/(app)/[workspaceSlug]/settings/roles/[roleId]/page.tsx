"use client";

import { useWorkspaces } from "../../../../../../src/hooks/useWorkspace";
import RoleEditor from "../../../../../../src/components/roles/RoleEditor";

export default function RoleEditorPage({
  params,
}: {
  params: { workspaceSlug: string; roleId: string };
}) {
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  if (!workspace) {
    return null;
  }

  // "new" is the create-mode sentinel
  const isNew = params.roleId === "new";

  return (
    <RoleEditor
      workspaceId={workspaceId}
      workspaceSlug={params.workspaceSlug}
      roleId={isNew ? undefined : params.roleId}
    />
  );
}
