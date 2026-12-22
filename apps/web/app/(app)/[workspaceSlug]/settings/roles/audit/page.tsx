"use client";

import { use } from "react";
import { useWorkspaces } from "../../../../../../src/hooks/useWorkspace";
import PermissionAuditLog from "../../../../../../src/components/roles/PermissionAuditLog";

export default function PermissionAuditPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);

  if (!workspace) {
    return null;
  }

  return <PermissionAuditLog workspaceId={workspace.id} />;
}
