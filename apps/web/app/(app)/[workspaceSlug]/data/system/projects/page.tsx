"use client";

import { use } from "react";
import { SystemTablePage } from "../../../../../../src/components/base/SystemTablePage";

export default function SystemProjectsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  return (
    <SystemTablePage
      workspaceSlug={params.workspaceSlug}
      systemKey="projects"
      title="Projects (system)"
      description="Every project in this workspace you can access."
      canonicalPath={(record) => `/projects/${record.id}`}
    />
  );
}
