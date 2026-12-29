"use client";

import { useMemo, useState, useCallback } from "react";
import { ArrowUpDown } from "lucide-react";
import { useRouter } from "next/navigation";
import type { CombinedWorkspaceTree, RowDescriptor, TaskNode } from "@axon/shared-types";
import { useAllWorkStore } from "../../stores/all-work.store";
import { projectTree, filterAndSortRows } from "./tree-projection";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useTaskPanel } from "../../hooks/useTaskPanel";
import { api, errorText } from "../../lib/api-client";
import { useInvalidateAllWork } from "../../hooks/useAllWork";
import { useWorkspaceBySlug } from "../../hooks/useWorkspace";
import { useWorkRights } from "../../hooks/useWorkRights";
import { Refused } from "../access/ViewOnly";
import { useToast } from "../ui/Toast";
import { NoProjects } from "../access/NoProjects";

const DEFAULT_COLUMNS = [
  { key: "title", label: "Title", width: "flex-1 min-w-[200px]" },
  { key: "status", label: "Status", width: "w-24" },
  { key: "priority", label: "Priority", width: "w-20" },
  { key: "assignee", label: "Assignee", width: "w-28" },
  { key: "dueDate", label: "Due", width: "w-24" },
  { key: "project", label: "Project", width: "w-32" },
  { key: "updatedAt", label: "Updated", width: "w-24" },
];

type Props = {
  workspaceSlug: string;
  tree: CombinedWorkspaceTree | undefined;
  isLoading: boolean;
};

export function CombinedTableView({ workspaceSlug, tree, isLoading }: Props) {
  const store = useAllWorkStore();
  const { openTask } = useTaskPanel();
  const { data: workspace } = useWorkspaceBySlug(workspaceSlug);
  const router = useRouter();
  const companySlug = useCompanySlug();
  const { hasOpenProjects } = useMyCapabilities(workspace?.id);
  const rights = useWorkRights(workspace?.id);
  const { toast } = useToast();
  const invalidate = useInvalidateAllWork(workspace?.id);
  const [editingCell, setEditingCell] = useState<{ taskId: string; field: string } | null>(null);
  const [editValue, setEditValue] = useState("");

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

  const startEdit = (taskId: string, field: string, currentValue: string) => {
    setEditingCell({ taskId, field });
    setEditValue(currentValue);
  };

  const commitEdit = useCallback(async () => {
    if (!editingCell) return;
    const patch: Record<string, unknown> = {};
    if (editingCell.field === "title") patch["title"] = editValue;
    if (editingCell.field === "status") patch["status"] = editValue;
    if (editingCell.field === "priority") patch["priority"] = editValue;

    if (Object.keys(patch).length > 0) {
      try {
        await api.patch(`/tasks/${editingCell.taskId}`, patch);
        invalidate();
      } catch (err) {
        toast("error", errorText(err, "The task could not be changed."));
      }
    }
    setEditingCell(null);
  }, [editingCell, editValue, invalidate, toast]);

  const sortByColumn = (field: string) => {
    const sortField = field === "assignee" ? "assigneeName" : field === "project" ? "projectName" : field;
    if (store.sort.field === sortField) {
      store.setSort({ field: sortField as typeof store.sort.field, direction: store.sort.direction === "asc" ? "desc" : "asc" });
    } else {
      store.setSort({ field: sortField as typeof store.sort.field, direction: "asc" });
    }
  };

  if (isLoading) {
    return (
      <div className="p-4">
        <div className="h-8 bg-surface-2 rounded animate-pulse mb-1" />
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-7 bg-surface-2/50 rounded animate-pulse mb-0.5" />
        ))}
      </div>
    );
  }

  if (!tree || tree.projects.length === 0) {
    return hasOpenProjects === false ? (
      <NoProjects workspaceId={workspace?.id} onCreate={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects`)} />
    ) : (
      <div className="text-center py-12 text-sm text-text-muted">No matching tasks. Try adjusting your filters.</div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead className="bg-surface-2 border-b border-border sticky top-0 z-10">
          <tr>
            {DEFAULT_COLUMNS.map((col) => (
              <th
                key={col.key}
                className={`px-3 py-2 text-left text-[11px] uppercase tracking-wide text-text-muted font-medium cursor-pointer hover:text-text ${col.width}`}
                onClick={() => sortByColumn(col.key)}
              >
                <span className="inline-flex items-center gap-1">
                  {col.label}
                  {store.sort.field === (col.key === "assignee" ? "assigneeName" : col.key === "project" ? "projectName" : col.key) && (
                    <ArrowUpDown size={10} className="text-accent" />
                  )}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.kind !== "task") {
              return (
                <GroupHeaderRow
                  key={`group-${row.kind}-${row.node.id}`}
                  row={row}
                  colSpan={DEFAULT_COLUMNS.length}
                  isCollapsed={
                    row.kind === "project"
                      ? store.collapsedProjectIds.includes(row.node.id)
                      : store.collapsedSectionIds.includes(row.node.id)
                  }
                  onToggle={() =>
                    row.kind === "project"
                      ? store.toggleProjectCollapse(row.node.id)
                      : store.toggleSectionCollapse(row.node.id)
                  }
                />
              );
            }

            const t = row.node;
            const { allowed: mayEdit, reason } = rights.mayEditTask(t);
            const valueCell = `px-3 py-1.5 text-xs ${mayEdit ? "cursor-pointer" : ""}`;
            const isEditing = (field: string) =>
              editingCell?.taskId === t.id && editingCell.field === field;

            return (
              <tr
                key={`task-${t.id}`}
                className="border-b border-border/20 hover:bg-surface-2/30"
                style={{ paddingLeft: row.depth * 20 }}
              >
                {/* Title — click opens detail panel */}
                <td
                  className="px-3 py-1.5 text-sm text-text cursor-pointer hover:text-accent"
                  style={{ paddingLeft: row.depth * 20 + 12 }}
                  onClick={() => openTask(t.id)}
                >
                  {t.title}
                </td>
                {/* Status — click to inline-edit */}
                <td
                  className={valueCell}
                  onClick={mayEdit ? () => startEdit(t.id, "status", t.status) : undefined}
                >
                  {isEditing("status") ? (
                    <select
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      onBlur={() => void commitEdit()}
                      autoFocus
                      className="bg-bg border border-accent rounded px-1 py-0.5 text-xs text-text"
                    >
                      {["todo", "in_progress", "in_review", "done"].map((s) => (
                        <option key={s} value={s}>{s.replace("_", " ")}</option>
                      ))}
                    </select>
                  ) : (
                    <Refused reason={reason}>
                      <span className="px-1.5 py-0.5 rounded-full bg-surface-2 text-text-muted">
                        {t.status.replace("_", " ")}
                      </span>
                    </Refused>
                  )}
                </td>
                {/* Priority */}
                <td
                  className={valueCell}
                  onClick={mayEdit ? () => startEdit(t.id, "priority", t.priority) : undefined}
                >
                  {isEditing("priority") ? (
                    <select
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      onBlur={() => void commitEdit()}
                      autoFocus
                      className="bg-bg border border-accent rounded px-1 py-0.5 text-xs text-text"
                    >
                      {["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"].map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                  ) : (
                    <Refused reason={reason}>
                      <span className="text-text-muted">{t.priority}</span>
                    </Refused>
                  )}
                </td>
                <td className="px-3 py-1.5 text-xs text-text-muted truncate max-w-[120px]">
                  {t.assigneeName ?? "—"}
                </td>
                <td className="px-3 py-1.5 text-xs text-text-muted tabular-nums">
                  {t.dueDate
                    ? new Date(t.dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })
                    : "—"}
                </td>
                <td className="px-3 py-1.5 text-xs text-text-muted truncate max-w-[130px]">
                  {t.projectName}
                </td>
                <td className="px-3 py-1.5 text-[10px] text-text-muted tabular-nums">
                  {new Date(t.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GroupHeaderRow({
  row,
  colSpan,
  isCollapsed,
  onToggle,
}: {
  row: RowDescriptor;
  colSpan: number;
  isCollapsed: boolean;
  onToggle: () => void;
}) {
  if (row.kind === "task") return null;
  const node = row.node;
  const indent = row.depth * 20;
  const total = "totalTasks" in node ? node.totalTasks : 0;
  const done = "completedTasks" in node ? node.completedTasks : 0;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  const bg =
    row.kind === "project"
      ? "bg-surface"
      : row.kind === "section"
        ? "bg-surface/50"
        : "bg-bg";

  return (
    <tr
      className={`border-b border-border cursor-pointer hover:bg-surface-2/50 ${bg}`}
      onClick={onToggle}
    >
      <td
        colSpan={colSpan}
        className="px-3 py-2"
        style={{ paddingLeft: indent + 12 }}
      >
        <span className="inline-flex items-center gap-2">
          <span className="text-text-muted text-xs">{isCollapsed ? "▸" : "▾"}</span>
          {"color" in node && node.color && (
            <span
              className="w-2.5 h-2.5 rounded inline-block"
              style={{ backgroundColor: node.color }}
            />
          )}
          <span
            className={`font-medium ${
              row.kind === "project" ? "text-sm text-text" : "text-xs text-text-muted uppercase tracking-wide"
            }`}
          >
            {node.name}
          </span>
          <span className="text-[10px] text-text-muted tabular-nums">
            {total} task{total === 1 ? "" : "s"} · {pct}%
          </span>
        </span>
      </td>
    </tr>
  );
}
