"use client";

import { use, useState } from "react";
import { Suspense } from "react";
import { ListView } from "../../../../../../src/components/list/ListView";
import { TaskDetailPanel } from "../../../../../../src/components/tasks/TaskDetailPanel";
import { SectionDetailPanel } from "../../../../../../src/components/sections/SectionDetailPanel";
import { useSections } from "../../../../../../src/hooks/useProjects";

export default function ListViewPage(props: { params: Promise<{ projectId: string }> }) {
  const params = use(props.params);
  const { data: sections = [] } = useSections(params.projectId);
  const [editingSection, setEditingSection] = useState<{
    id: string; name: string; color: string | null; isMilestone: boolean; parentSectionId: string | null;
    description?: string | null; startDate?: string | null; dueDate?: string | null;
    assigneeId?: string | null; estimateMinutes?: number | null; teamId?: string | null;
  } | null>(null);

  const handleSectionClick = (sectionId: string) => {
    const s = (sections as Array<Record<string, unknown>>).find((sec) => sec.id === sectionId);
    if (s) {
      setEditingSection({
        id: s.id as string,
        name: s.name as string,
        color: (s.color as string | null) ?? null,
        isMilestone: (s.isMilestone as boolean) ?? false,
        parentSectionId: (s.parentSectionId as string | null) ?? null,
        description: (s.description as string | null) ?? null,
        startDate: (s.startDate as string | null) ?? null,
        dueDate: (s.dueDate as string | null) ?? null,
        assigneeId: (s.assigneeId as string | null) ?? null,
        estimateMinutes: (s.estimateMinutes as number | null) ?? null,
        teamId: (s.teamId as string | null) ?? null,
      });
    }
  };

  return (
    <>
      <ListView
        projectId={params.projectId}
        onSectionClick={handleSectionClick}
        onSectionAdded={(s) => setEditingSection({
          id: s.id,
          name: s.name,
          color: s.color ?? null,
          isMilestone: s.isMilestone ?? false,
          parentSectionId: s.parentSectionId ?? null,
        })}
      />
      <Suspense>
        <TaskDetailPanel />
      </Suspense>
      {editingSection && (
        <SectionDetailPanel
          section={{ ...editingSection, projectId: params.projectId }}
          onClose={() => setEditingSection(null)}
        />
      )}
    </>
  );
}
