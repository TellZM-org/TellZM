"use client";

/**
 * Legacy URL — content moved into Your work → Activities tab.
 * Kept as a thin wrapper so existing bookmarks / deep-links don't break.
 */

import { useParams } from "next/navigation";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { MyActivitiesView } from "../../../../../src/components/my-activities/MyActivitiesView";
import { withAccess } from "../../../../../src/components/access/withAccess";

function MyActivitiesPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  return (
    <MyActivitiesView
      workspaceId={workspace?.id}
      workspaceSlug={params?.workspaceSlug ?? ""}
      showHeader
    />
  );
}

export default withAccess({ capability: "view_processes" }, MyActivitiesPage);
