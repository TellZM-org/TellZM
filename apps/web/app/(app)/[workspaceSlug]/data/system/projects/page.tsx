"use client";

import { SystemTablePage } from "../../../../../../src/components/base/SystemTablePage";

export default function SystemProjectsPage({
  params,
}: {
  params: { workspaceSlug: string };
}) {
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
