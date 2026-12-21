"use client";

import type { ProjectInsightDTO } from "@axon/shared-types";
import { ProjectCard } from "./ProjectCard";

type ProjectInsightsProps = {
  projects: ProjectInsightDTO[] | undefined;
  totalProjectCount?: number;
};

function SkeletonCard() {
  return (
    <div className="rounded-lg border border-border bg-surface p-4 animate-pulse">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-sm bg-surface-2" />
          <div className="h-4 w-28 rounded bg-surface-2" />
        </div>
        <div className="h-5 w-16 rounded-full bg-surface-2" />
      </div>
      <div className="h-1.5 rounded-full bg-surface-2 mb-1.5" />
      <div className="h-3 w-20 rounded bg-surface-2 mb-1" />
      <div className="h-3 w-40 rounded bg-surface-2" />
    </div>
  );
}

export function ProjectInsights({ projects, totalProjectCount }: ProjectInsightsProps) {
  const isLoading = projects === undefined;
  const count = totalProjectCount ?? projects?.length ?? 0;

  return (
    <div>
      {/* Header */}
      <div className="flex items-center gap-2 mb-3">
        <h2 className="text-sm font-medium text-text">Project Progress</h2>
        <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-text-muted">
          {count}
        </span>
      </div>

      {/* Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {isLoading
          ? Array.from({ length: 3 }).map((_, i) => <SkeletonCard key={i} />)
          : projects.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
      </div>

      {/* View all link */}
      {!isLoading &&
        totalProjectCount !== undefined &&
        totalProjectCount > projects.length && (
          <div className="mt-3 text-center">
            <span className="text-xs text-accent hover:text-accent-hover cursor-pointer transition-colors">
              View all projects
            </span>
          </div>
        )}
    </div>
  );
}
