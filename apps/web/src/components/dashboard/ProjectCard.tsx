"use client";

import Link from "next/link";
import type { ProjectInsightDTO } from "@axon/shared-types";

type ProjectCardProps = {
  project: ProjectInsightDTO;
};

function getHealthBadge(project: ProjectInsightDTO) {
  switch (project.health) {
    case "overdue":
      return {
        label: `${project.overdueCount} overdue`,
        className: "bg-danger text-white",
      };
    case "stale": {
      let staleDays = 0;
      if (project.lastActivityAt) {
        const diff = Date.now() - new Date(project.lastActivityAt).getTime();
        staleDays = Math.floor(diff / (1000 * 60 * 60 * 24));
      }
      return {
        label: staleDays > 0 ? `Stale ${staleDays}d` : "Stale",
        className: "bg-warning text-black",
      };
    }
    case "at_risk":
      return {
        label: "Unassigned",
        className: "bg-warning/10 text-warning border border-warning/30",
      };
    case "on_track":
      return {
        label: "On Track",
        className: "bg-success text-black",
      };
  }
}

function getProgressColor(percent: number) {
  if (percent > 70) return "bg-success";
  if (percent >= 30) return "bg-warning";
  return "bg-danger";
}

export function ProjectCard({ project }: ProjectCardProps) {
  const badge = getHealthBadge(project);

  return (
    <div className="rounded-lg border border-border bg-surface p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <Link
          href={`/${project.workspaceSlug}/projects/${project.slug ?? project.id}/board`}
          className="flex items-center gap-2 min-w-0 no-underline group"
        >
          <div
            className="w-3 h-3 rounded-sm flex-shrink-0"
            style={{ backgroundColor: project.color ?? "var(--color-accent)" }}
          />
          <span className="text-sm font-medium text-text truncate group-hover:text-accent transition-colors">
            {project.name}
          </span>
        </Link>
        <span
          className={`flex-shrink-0 ml-2 rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>

      {/* Progress */}
      {project.totalTasks === 0 ? (
        <p className="text-xs text-text-muted">No tasks yet</p>
      ) : (
        <>
          <div className="w-full h-1.5 rounded-full bg-surface-2 mb-1.5">
            <div
              className={`h-full rounded-full transition-all ${getProgressColor(project.completionPercent)}`}
              style={{ width: `${project.completionPercent}%` }}
            />
          </div>
          <p className="text-xs text-text-muted mb-1">
            {project.completionPercent}% complete
          </p>
          <p className="text-xs text-text-muted">
            {project.openTasks} open &middot; {project.inProgressTasks} in progress &middot; {project.doneTasks} done
          </p>
        </>
      )}
    </div>
  );
}
