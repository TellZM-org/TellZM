"use client";

import { useState } from "react";
import { Loader2, RefreshCw, Users } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTeamDashboard } from "../../hooks/useTeamDashboard";
import { qk } from "../../lib/queryKeys";
import { TeamTaskList } from "./TeamTaskList";
import { TeamWorkload } from "./TeamWorkload";
import { TeamActivityFeed } from "./TeamActivityFeed";
import { TeamAnalytics } from "./TeamAnalytics";
import { TeamCollabHub } from "./TeamCollabHub";

type TeamDashboardProps = {
  teamId: string;
  workspaceSlug: string;
};

const TABS = ["Overview", "Workload", "Analytics", "Collaboration"] as const;
type Tab = typeof TABS[number];

function getInitialColor(name: string | null): string {
  const str = name ?? "unknown";
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 50%, 45%)`;
}

export function TeamDashboard({ teamId, workspaceSlug }: TeamDashboardProps) {
  const [activeTab, setActiveTab] = useState<Tab>("Overview");
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useTeamDashboard(teamId);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <p className="text-text-muted mb-2">Failed to load team dashboard</p>
          <button
            onClick={() => void queryClient.invalidateQueries({ queryKey: qk.teamDashboard(teamId) })}
            className="inline-flex items-center gap-1.5 text-sm text-accent hover:text-accent-hover transition-colors"
          >
            <RefreshCw size={14} />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { team, members, summary } = data;

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto p-6 space-y-6">
        {/* Header */}
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div
              className="w-4 h-4 rounded-sm flex-shrink-0"
              style={{ backgroundColor: team.color ?? "var(--color-accent)" }}
            />
            <div>
              <h1 className="text-xl font-semibold text-text">{team.name}</h1>
              {team.description && (
                <p className="text-sm text-text-muted mt-0.5">{team.description}</p>
              )}
            </div>
          </div>

          {/* Member avatars */}
          <div className="flex items-center gap-2">
            <div className="flex -space-x-2">
              {members.slice(0, 5).map((member) => (
                <div
                  key={member.id}
                  className="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-medium text-white border-2 border-bg"
                  style={{ backgroundColor: getInitialColor(member.name) }}
                  title={member.name ?? member.email}
                >
                  {member.name ? member.name.charAt(0).toUpperCase() : member.email.charAt(0).toUpperCase()}
                </div>
              ))}
            </div>
            <span className="flex items-center gap-1 text-xs text-text-muted">
              <Users size={12} />
              {members.length}
            </span>
          </div>
        </div>

        {/* Summary stat cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <StatCard label="Total Tasks" value={summary.totalTasks} />
          <StatCard label="Open" value={summary.openTasks} />
          <StatCard label="In Progress" value={summary.inProgressTasks} color="text-info" />
          <StatCard label="Done" value={summary.doneTasks} color="text-success" />
          <StatCard
            label="Overdue"
            value={summary.overdueTasks}
            color={summary.overdueTasks > 0 ? "text-danger" : undefined}
          />
        </div>

        {/* Tab navigation */}
        <div className="flex items-center gap-1 border-b border-border">
          {TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
                activeTab === tab
                  ? "text-accent border-accent"
                  : "text-text-muted border-transparent hover:text-text hover:border-border"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div>
          {activeTab === "Overview" && (
            <TeamTaskList projectBreakdown={data.projectBreakdown} workspaceSlug={workspaceSlug} />
          )}
          {activeTab === "Workload" && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <TeamWorkload members={data.members} />
              <TeamActivityFeed activity={data.activity} />
            </div>
          )}
          {activeTab === "Analytics" && <TeamAnalytics teamId={teamId} />}
          {activeTab === "Collaboration" && (
            <TeamCollabHub dashboard={data} teamId={teamId} />
          )}
        </div>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  color,
}: {
  label: string;
  value: number;
  color?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <p className="text-xs text-text-muted mb-1">{label}</p>
      <span className={`text-2xl font-semibold ${color ?? "text-text"}`}>{value}</span>
    </div>
  );
}
