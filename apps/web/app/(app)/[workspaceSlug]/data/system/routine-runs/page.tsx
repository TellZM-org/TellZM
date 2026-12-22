"use client";

import { use } from "react";
import { SystemTablePage } from "../../../../../../src/components/base/SystemTablePage";

export default function SystemRoutineRunsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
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
