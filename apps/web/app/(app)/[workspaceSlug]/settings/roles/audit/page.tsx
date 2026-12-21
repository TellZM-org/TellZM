"use client";

import { useWorkspaces } from "../../../../../../src/hooks/useWorkspace";
import PermissionAuditLog from "../../../../../../src/components/roles/PermissionAuditLog";

export default function PermissionAuditPage({
  params,
}: {
  params: { workspaceSlug: string };
}) {
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);

  if (!workspace) {
    return null;
  }

  return <PermissionAuditLog workspaceId={workspace.id} />;
}
