"use client";

import { useMemo } from "react";
import { Layers, Plus } from "lucide-react";
import Link from "next/link";
import type { CombinedWorkspaceTree } from "@axon/shared-types";
import { useAllWorkStore } from "../../stores/all-work.store";
import { projectTree, filterAndSortRows } from "./tree-projection";
import { CombinedTreeRow } from "./CombinedTreeRow";
import { useTaskPanel } from "../../hooks/useTaskPanel";

type Props = {
  workspaceSlug: string;
  tree: CombinedWorkspaceTree | undefined;
  isLoading: boolean;
};

export function CombinedListView({ workspaceSlug, tree, isLoading }: Props) {
  const store = useAllWorkStore();
  const { openTask } = useTaskPanel();

  const rows = useMemo(() => {
    if (!tree) return [];
    const projected = projectTree(tree, {
      showSections: store.showSections,
      showSubSections: store.showSubSections,
      showTasks: store.showTasks,
      collapsedProjectIds: store.collapsedProjectIds,
      collapsedSectionIds: store.collapsedSectionIds,
    });
    return filterAndSortRows(
      projected,
      {
        search: store.filters.search,
        status: store.filters.status,
        priority: store.filters.priority,
        assigneeIds: store.filters.assigneeIds,
        tagIds: store.filters.tagIds,
      },
      store.sort,
    );
  }, [tree, store]);

  if (isLoading) {
    return (
      <div className="space-y-2 p-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="space-y-1">
            <div className="h-8 bg-surface-2 rounded animate-pulse" />
            {Array.from({ length: 4 }).map((__, j) => (
              <div key={j} className="h-6 bg-surface-2/50 rounded animate-pulse ml-5" />
            ))}
          </div>
        ))}
      </div>
    );
  }

  if (!tree || tree.projects.length === 0) {
    return (
      <div className="text-center py-16 border border-dashed border-border rounded-lg mx-4 my-6">
        <Layers size={32} className="mx-auto mb-3 text-text-muted opacity-40" />
        <h2 className="text-sm font-medium text-text mb-1">No projects yet</h2>
        <p className="text-xs text-text-muted mb-4 max-w-sm mx-auto">
          Create your first project to see all your work in one place.
        </p>
        <Link
          href={`/${workspaceSlug}`}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover"
        >
          <Plus size={14} /> Create a project
        </Link>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="text-center py-12 text-sm text-text-muted">
        No matching tasks. Try adjusting your filters.
      </div>
    );
  }

  return (
    <div className="border-t border-border">
      {rows.map((row) => {
        const key =
          row.kind === "task"
            ? `task-${row.node.id}`
            : row.kind === "project"
              ? `proj-${row.node.id}`
              : row.kind === "section"
                ? `sec-${row.node.id}`
                : `sub-${row.node.id}`;

        const nodeId =
          row.kind === "project"
            ? row.node.id
            : row.kind === "section" || row.kind === "subSection"
              ? row.node.id
              : "";

        const isCollapsed =
          row.kind === "project"
            ? store.collapsedProjectIds.includes(row.node.id)
            : (row.kind === "section" || row.kind === "subSection")
              ? store.collapsedSectionIds.includes(row.node.id)
              : false;

        const toggleCollapse =
          row.kind === "project"
            ? () => store.toggleProjectCollapse(row.node.id)
            : (row.kind === "section" || row.kind === "subSection")
              ? () => store.toggleSectionCollapse(nodeId)
              : () => {};

        return (
          <CombinedTreeRow
            key={key}
            row={row}
            workspaceSlug={workspaceSlug}
            isCollapsed={isCollapsed}
            onToggleCollapse={toggleCollapse}
            onClickTask={(taskId) => openTask(taskId)}
          />
        );
      })}
    </div>
  );
}
