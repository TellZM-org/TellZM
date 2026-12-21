"use client";

import { SystemTablePage } from "../../../../../../src/components/base/SystemTablePage";

export default function SystemRoutineRunsPage({
  params,
}: {
  params: { workspaceSlug: string };
}) {
  return (
    <SystemTablePage
      workspaceSlug={params.workspaceSlug}
      systemKey="routine_runs"
      title="Routine runs (system)"
      description="Every routine run in this workspace — completion history and trends."
      canonicalPath={(record) => {
        const routineId = record.values["routineId"];
        if (typeof routineId !== "string" || !routineId) return null;
        return `/routines/${routineId}`;
      }}
    />
  );
}
