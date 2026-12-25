"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import type { MyDashboardResponse } from "@axon/shared-types";
import { taskPath } from "@axon/shared-types";
import {
  CheckSquare,
  AlertTriangle,
  CheckCircle,
  Calendar,
  Clock,
  Plus,
  Folder,
  RefreshCw,
  Loader2,
  Workflow,
} from "lucide-react";
import Link from "next/link";
import { usePersonalWorkspace } from "../../hooks/usePersonalWorkspace";

function formatRelativeDate(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round(
    (target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24),
  );

  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  if (diffDays === -1) return "Yesterday";

  return date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function formatRelativeTime(timestamp: string): string {
  const diff = Date.now() - new Date(timestamp).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function StatCard({
  icon: Icon,
  value,
  label,
  variant = "default",
}: {
  icon: typeof CheckSquare;
  value: number;
  label: string;
  variant?: "default" | "danger" | "success";
}) {
  const colorMap = {
    default: "text-accent",
    danger: "text-danger",
    success: "text-success",
  };

  return (
    <div className="bg-surface rounded-lg border border-border p-4 flex items-center gap-4">
      <div
        className={`flex items-center justify-center w-10 h-10 rounded-lg bg-surface-2 ${colorMap[variant]}`}
      >
        <Icon size={20} />
      </div>
      <div>
        <p className="text-2xl font-semibold text-text">{value}</p>
        <p className="text-sm text-text-muted">{label}</p>
      </div>
    </div>
  );
}

export function MyWorkDashboard() {
  const {
    data: dashboard,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ["myDashboard"],
    queryFn: () => api.get<MyDashboardResponse>("/my-work/dashboard"),
  });

  const { data: personalWs } = usePersonalWorkspace();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !dashboard) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <p className="text-text-muted mb-2">Failed to load dashboard</p>
          <button
            onClick={() => void refetch()}
            className="text-sm text-accent hover:text-accent-hover"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const wsSlug = personalWs?.slug ?? "";

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto p-6 space-y-6">
        {/* Header */}
        <div>
          <h1 className="text-xl font-semibold text-text">My Dashboard</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Your personal overview across all workspaces
          </p>
        </div>

        {/* Quick Stats */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <StatCard
            icon={CheckSquare}
            value={dashboard.quickStats.totalTasks}
            label="Total Tasks"
          />
          <StatCard
            icon={AlertTriangle}
            value={dashboard.quickStats.overdueTasks}
            label="Overdue"
            variant="danger"
          />
          <StatCard
            icon={CheckCircle}
            value={dashboard.quickStats.completedToday}
            label="Completed Today"
            variant="success"
          />
        </div>

        {/* Upcoming Tasks */}
        <div className="bg-surface rounded-lg border border-border p-4">
          <div className="flex items-center gap-2 mb-4">
            <Calendar size={16} className="text-accent" />
            <h2 className="text-sm font-medium text-text">Upcoming Tasks</h2>
          </div>
          {dashboard.upcomingTasks.length === 0 ? (
            <p className="text-sm text-text-muted py-4 text-center">
              No upcoming tasks in the next 7 days
            </p>
          ) : (
            <div className="space-y-4">
              {dashboard.upcomingTasks.map((group) => (
                <div key={group.date}>
                  <h3 className="text-xs font-medium text-text-muted uppercase tracking-wide mb-2">
                    {formatRelativeDate(group.date)}
                  </h3>
                  <div className="space-y-1">
                    {group.tasks.map((task) => (
                      <Link
                        key={task.id}
                        href={taskPath(task.workspaceSlug, task.id)}
                        className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-surface-2 transition-colors group no-underline"
                      >
                        <span className="text-sm text-text group-hover:text-accent transition-colors truncate">
                          {task.title}
                        </span>
                        <span className="text-xs text-text-muted flex-shrink-0 ml-3">
                          {task.workspaceName}
                        </span>
                      </Link>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Upcoming SLA Deadlines */}
        <div className="bg-surface rounded-lg border border-border p-4">
          <div className="flex items-center gap-2 mb-4">
            <Workflow size={16} className="text-accent" />
            <h2 className="text-sm font-medium text-text">Upcoming SLA Deadlines</h2>
          </div>
          {dashboard.upcomingInstances.length === 0 ? (
            <p className="text-sm text-text-muted py-4 text-center">
              No form-process instances coming due in the next 7 days
            </p>
          ) : (
            <div className="space-y-4">
              {dashboard.upcomingInstances.map((group) => (
                <div key={group.date}>
                  <h3 className="text-xs font-medium text-text-muted uppercase tracking-wide mb-2">
                    {formatRelativeDate(group.date)}
                  </h3>
                  <div className="space-y-1">
                    {group.instances.map((instance) => {
                      const slaPast = instance.slaDeadline ? new Date(instance.slaDeadline) < new Date() : false;
                      return (
                        <Link
                          key={instance.id}
                          href={`/${instance.workspaceSlug}/processes/instances/${instance.id}`}
                          className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-surface-2 transition-colors group no-underline gap-3"
                        >
                          <div className="flex flex-col min-w-0 flex-1">
                            <span className="text-sm text-text group-hover:text-accent transition-colors truncate">
                              {instance.masterName}
                            </span>
                            <span className="text-xs text-text-muted truncate">
                              {instance.templateName}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {instance.status === "SLA_BREACHED" && (
                              <AlertTriangle size={12} className={slaPast ? "text-danger" : "text-warning"} />
                            )}
                            <span className="text-xs text-text-muted">
                              {instance.workspaceName}
                            </span>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recent Activity */}
        <div className="bg-surface rounded-lg border border-border p-4">
          <div className="flex items-center gap-2 mb-4">
            <Clock size={16} className="text-accent" />
            <h2 className="text-sm font-medium text-text">Recent Activity</h2>
          </div>
          {dashboard.recentActivity.length === 0 ? (
            <p className="text-sm text-text-muted py-4 text-center">
              No recent activity
            </p>
          ) : (
            <div className="space-y-1">
              {dashboard.recentActivity.map((activity, i) => (
                <div
                  key={`${activity.timestamp}-${i}`}
                  className="flex items-center justify-between px-3 py-2 rounded-md"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm text-text-muted capitalize flex-shrink-0">
                      {activity.action}
                    </span>
                    <span className="text-sm text-text truncate">
                      {activity.entityName}
                    </span>
                    <span className="text-xs text-text-muted flex-shrink-0">
                      in {activity.workspaceName}
                    </span>
                  </div>
                  <span className="text-xs text-text-muted flex-shrink-0 ml-3">
                    {formatRelativeTime(activity.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Quick Actions */}
        {wsSlug && (
          <div className="bg-surface rounded-lg border border-border p-4">
            <h2 className="text-sm font-medium text-text mb-3">
              Quick Actions
            </h2>
            <div className="flex flex-wrap gap-3">
              <Link
                href={`/${wsSlug}/projects`}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-surface-2 border border-border text-sm text-text hover:border-accent/50 hover:text-accent transition-colors no-underline"
              >
                <Folder size={14} />
                Create Project
              </Link>
              <Link
                href={`/${wsSlug}/routines`}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-surface-2 border border-border text-sm text-text hover:border-accent/50 hover:text-accent transition-colors no-underline"
              >
                <RefreshCw size={14} />
                Create Routine
              </Link>
              <Link
                href={`/${wsSlug}/data`}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-surface-2 border border-border text-sm text-text hover:border-accent/50 hover:text-accent transition-colors no-underline"
              >
                <Plus size={14} />
                Create Table
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
