"use client";

import { use } from "react";
import { useViewOnly } from "../../../../../../src/components/access/ViewOnly";
import { LinkedPages } from "../../../../../../src/components/pages/LinkedPages";
import { useProject } from "../../../../../../src/hooks/useProjects";

export default function ProjectPagesPage(props: { params: Promise<{ workspaceSlug: string; projectId: string }> }) {
  const params = use(props.params);
  // The address may carry the slug of the project; the pages are asked with its id.
  const { data: project } = useProject(params.projectId);
  const isViewOnly = useViewOnly();
  return (
    <LinkedPages
      workspaceId={project?.workspaceId}
      workspaceSlug={params.workspaceSlug}
      place={{ kind: "project", id: project?.id ?? "" }}
      canAdd={!isViewOnly}
    />
  );
}
