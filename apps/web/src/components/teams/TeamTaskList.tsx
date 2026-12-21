"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, ChevronDown, AlertCircle } from "lucide-react";
import type { TeamDashboardDTO } from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type TeamTaskListProps = {
  projectBreakdown: TeamDashboardDTO["projectBreakdown"];
  workspaceSlug: string;
};

export function TeamTaskList({ projectBreakdown, workspaceSlug }: TeamTaskListProps) {
  const companySlug = useCompanySlug();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  if (projectBreakdown.length === 0) {
    return (
      <div className="text-center py-12">
        <p className="text-sm text-text-muted">No projects assigned to this team</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {projectBreakdown.map((project) => {
        const isCollapsed = collapsed[project.projectId] ?? false;
        const progressPct = project.taskCount > 0
          ? Math.round((project.doneCount / project.taskCount) * 100)
          : 0;

        return (
          <div key={project.projectId} className="rounded-lg border border-border bg-surface">
            {/* Project header */}
            <button
              type="button"
              onClick={() =>
                setCollapsed((prev) => ({ ...prev, [project.projectId]: !isCollapsed }))
              }
              className="w-full flex items-center gap-3 p-4 text-left hover:bg-surface-2 transition-colors rounded-lg"
            >
              {isCollapsed ? (
                <ChevronRight size={16} className="text-text-muted flex-shrink-0" />
              ) : (
                <ChevronDown size={16} className="text-text-muted flex-shrink-0" />
              )}
              <div
                className="w-3 h-3 rounded-sm flex-shrink-0"
                style={{ backgroundColor: project.projectColor ?? "var(--color-accent)" }}
              />
              <span className="text-sm font-medium text-text flex-1 truncate">
                {project.projectName}
              </span>
              <span className="text-xs text-text-muted">
                {project.doneCount}/{project.taskCount} tasks
              </span>
              {project.overdueCount > 0 && (
                <span className="flex items-center gap-1 text-xs font-medium text-danger bg-danger/10 px-2 py-0.5 rounded-full">
                  <AlertCircle size={12} />
                  {project.overdueCount} overdue
                </span>
              )}
            </button>

            {/* Project details */}
            {!isCollapsed && (
              <div className="px-4 pb-4 space-y-3">
                {/* Progress bar */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-text-muted">
                    <span>Progress</span>
                    <span>{progressPct}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-accent transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>

                {/* Stats row */}
                <div className="flex items-center gap-4 text-xs">
                  <span className="text-text-muted">
                    Total: <span className="text-text font-medium">{project.taskCount}</span>
                  </span>
                  <span className="text-text-muted">
                    Done: <span className="text-success font-medium">{project.doneCount}</span>
                  </span>
                  {project.overdueCount > 0 && (
                    <span className="text-text-muted">
                      Overdue: <span className="text-danger font-medium">{project.overdueCount}</span>
                    </span>
                  )}
                </div>

                {/* Link to project */}
                <Link
                  href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${project.projectId}/board`}
                  className="inline-flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors no-underline"
                >
                  Open project
                  <ChevronRight size={12} />
                </Link>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
