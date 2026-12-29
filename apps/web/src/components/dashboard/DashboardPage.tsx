"use client";

import { useState, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useDashboard } from "../../hooks/useDashboard";
import { api, errorText } from "../../lib/api-client";
import { useToast } from "../ui/Toast";
import { qk } from "../../lib/queryKeys";
import { TaskSection } from "./TaskSection";
import { QuickActions } from "./QuickActions";
import { CreateTaskDialog } from "./CreateTaskDialog";
import { CreateProjectDialog } from "./CreateProjectDialog";
import { WorkspaceNav } from "./WorkspaceNav";
import { InsightsCards } from "./InsightsCards";
import { RoutineWidget } from "./RoutineWidget";
import { EmptyProjectState } from "./EmptyProjectState";
import { ProjectInsights } from "./ProjectInsights";
import { AtRiskProcessesWidget } from "./AtRiskProcessesWidget";
import { Loader2, CheckCircle2 } from "lucide-react";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useIsGuest } from "../../hooks/useWorkspace";
import { useWorkRights } from "../../hooks/useWorkRights";
import { NoProjects } from "../access/NoProjects";

type DashboardPageProps = {
  workspaceId?: string;
  workspaceName?: string;
  workspaceSlug?: string;
};

export function DashboardPage({ workspaceId, workspaceName, workspaceSlug }: DashboardPageProps = {}) {
  const companySlug = useCompanySlug();
  const { mayCreateProjects, hasOpenProjects } = useMyCapabilities(workspaceId);
  const isViewOnly = useIsGuest(workspaceId);
  const mayCreateHere = useWorkRights(workspaceId).mayCreateTask.allowed;
  const { data, isLoading, error } = useDashboard(workspaceId);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);

  const handleCompleteTask = useCallback(
    async (taskId: string) => {
      try {
        await api.patch(`/tasks/${taskId}`, { status: "done" });
      } catch (err) {
        toast("error", errorText(err, "The task could not be completed."));
      }
      void queryClient.invalidateQueries({ queryKey: qk.dashboard() });
    },
    [queryClient, toast],
  );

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
          <p className="text-text-muted mb-2">Failed to load dashboard</p>
          <button
            onClick={() => void queryClient.invalidateQueries({ queryKey: qk.dashboard() })}
            className="text-sm text-accent hover:text-accent-hover"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const forNewTasks = data.workspaces.filter((w) => w.mayCreateTasks && (!workspaceId || w.id === workspaceId));
  const hasNoTasks =
    data.tasks.overdue.length === 0 &&
    data.tasks.dueToday.length === 0 &&
    data.tasks.upcoming.length === 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto p-6 space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold text-text">
              {workspaceName ? workspaceName : "Dashboard"}
            </h1>
            <p className="text-sm text-text-muted mt-0.5">
              {workspaceId
                ? "Tasks and activity in this workspace"
                : "Your tasks and activity across all workspaces"}
            </p>
          </div>
        </div>

        {/* Quick Actions */}
        <QuickActions
          onNewTask={() => setTaskDialogOpen(true)}
          onNewProject={() => setProjectDialogOpen(true)}
          showNewTask={mayCreateHere && forNewTasks.length > 0 && hasOpenProjects !== false}
          showNewProject={mayCreateProjects}
        />

        {/* Insights */}
        <InsightsCards insights={data.insights} />

        {/* At-risk processes — surfaces SLA escalations sooner than digging into
            each process. Hides itself when nothing is at risk. */}
        <AtRiskProcessesWidget processes={data.atRiskProcesses ?? []} />

        {/* Project Insights */}
        {hasOpenProjects === false ? (
          <NoProjects workspaceId={workspaceId} onCreate={() => setProjectDialogOpen(true)} />
        ) : data.projectInsights.length === 0 &&
        data.workspaces.every((w) => w.projectCount === 0) ? (
          <EmptyProjectState
            onCreateProject={() => setProjectDialogOpen(true)}
            workspaceName={workspaceName}
            showCreate={mayCreateProjects}
          />
        ) : data.projectInsights.length > 0 ? (
          <ProjectInsights projects={data.projectInsights} />
        ) : null}

        {/* Tasks */}
        {hasNoTasks ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <CheckCircle2 size={48} className="text-success/30 mb-4" />
            <h2 className="text-lg font-medium text-text mb-1">You're all caught up!</h2>
            <p className="text-sm text-text-muted">
              {workspaceId ? "No pending tasks with due dates in this workspace." : "No pending tasks with due dates across your workspaces."}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {data.tasks.overdue.length > 0 && (
              <TaskSection
                title="Overdue"
                tasks={data.tasks.overdue}
                totalCount={data.tasks.counts.overdue}
                variant="danger"
                groupParam="overdue"
                workspaceId={workspaceId}
                onCompleteTask={isViewOnly ? undefined : (id) => void handleCompleteTask(id)}
              />
            )}
            {data.tasks.dueToday.length > 0 && (
              <TaskSection
                title="Due Today"
                tasks={data.tasks.dueToday}
                totalCount={data.tasks.counts.dueToday}
                variant="warning"
                groupParam="today"
                workspaceId={workspaceId}
                onCompleteTask={isViewOnly ? undefined : (id) => void handleCompleteTask(id)}
              />
            )}
            {data.tasks.upcoming.length > 0 && (
              <TaskSection
                title="Upcoming"
                tasks={data.tasks.upcoming}
                totalCount={data.tasks.counts.upcoming}
                variant="default"
                groupParam="upcoming"
                workspaceId={workspaceId}
                onCompleteTask={isViewOnly ? undefined : (id) => void handleCompleteTask(id)}
              />
            )}
          </div>
        )}

        {/* Routines */}
        {data.routines.length > 0 && (
          <div className="bg-surface border border-border rounded-lg p-4">
            <h2 className="text-sm font-medium text-text mb-3">Active Routines</h2>
            <RoutineWidget routines={data.routines} />
          </div>
        )}

        {/* Workspace Navigation (global) or Project List (workspace-scoped) */}
        {workspaceId ? (
          data.workspaces[0] && data.workspaces[0].projects.length > 0 && (
            <div>
              <h2 className="text-sm font-medium text-text mb-3">Projects</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {data.workspaces[0].projects.map((project) => (
                  <a
                    key={project.id}
                    href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${project.slug ?? project.id}/board`}
                    className="group block rounded-lg border border-border bg-surface p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors no-underline"
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className="w-3 h-3 rounded-sm flex-shrink-0"
                        style={{ backgroundColor: project.color ?? "var(--color-accent)" }}
                      />
                      <span className="text-sm font-medium text-text group-hover:text-accent transition-colors">
                        {project.name}
                      </span>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )
        ) : (
          <div>
            <h2 className="text-sm font-medium text-text mb-3">Workspaces</h2>
            <WorkspaceNav workspaces={data.workspaces} />
          </div>
        )}
      </div>

      {/* Create Task Dialog */}
      <CreateTaskDialog
        isOpen={taskDialogOpen}
        onClose={() => setTaskDialogOpen(false)}
        workspaces={forNewTasks}
      />
      <CreateProjectDialog
        isOpen={projectDialogOpen}
        onClose={() => setProjectDialogOpen(false)}
        workspaces={workspaceId ? data.workspaces.filter((w) => w.id === workspaceId) : data.workspaces}
        defaultWorkspaceId={workspaceId}
      />
    </div>
  );
}
