"use client";

import { SystemTablePage } from "../../../../../../src/components/base/SystemTablePage";

export default function SystemTasksPage({
  params,
}: {
  params: { workspaceSlug: string };
}) {
  return (
    <SystemTablePage
      workspaceSlug={params.workspaceSlug}
      systemKey="tasks"
      title="Tasks (system)"
      description="Every task across every project you can access. Edit via the canonical Projects UI."
      canonicalPath={(record) => {
        const projectId = record.values["projectId"];
        if (typeof projectId !== "string" || !projectId) return null;
        return `/projects/${projectId}?taskId=${record.id}`;
      }}
    />
  );
}
