"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { DashboardWorkspaceDTO } from "@axon/shared-types";

const PLAN_COLORS: Record<string, string> = {
  FREE: "bg-surface-2 text-text-muted",
  STARTER: "bg-info/20 text-info",
  PRO: "bg-accent/20 text-accent",
  ENTERPRISE: "bg-warning/20 text-warning",
};

type WorkspaceNavProps = {
  workspaces: DashboardWorkspaceDTO[];
};

export function WorkspaceNav({ workspaces }: WorkspaceNavProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {workspaces.map((ws) => {
        const isExpanded = expandedIds.has(ws.id);
        const planStyle = PLAN_COLORS[ws.plan] ?? PLAN_COLORS.FREE;

        return (
          <div
            key={ws.id}
            className="rounded-lg border border-border bg-surface p-4"
          >
            {/* Header */}
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-sm font-semibold text-text">{ws.name}</h3>
              <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${planStyle}`}>
                {ws.plan}
              </span>
            </div>

            {/* Subtitle */}
            <p className="text-xs text-text-muted mb-3">
              {ws.projectCount} project{ws.projectCount !== 1 ? "s" : ""}, {ws.memberCount} member{ws.memberCount !== 1 ? "s" : ""}
            </p>

            {/* Expand toggle */}
            {ws.projects.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => toggleExpanded(ws.id)}
                  className="flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors"
                >
                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  {isExpanded ? "Hide" : "Show"} projects
                </button>

                {isExpanded && (
                  <div className="mt-2 space-y-0.5">
                    {ws.projects.map((proj) => (
                      <Link
                        key={proj.id}
                        href={`/${ws.slug}/projects/${proj.id}/board`}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-text hover:bg-surface-2 transition-colors no-underline"
                      >
                        <div
                          className="w-2 h-2 rounded-sm flex-shrink-0"
                          style={{ backgroundColor: proj.color ?? "var(--color-accent)" }}
                        />
                        <span className="truncate">{proj.name}</span>
                      </Link>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
