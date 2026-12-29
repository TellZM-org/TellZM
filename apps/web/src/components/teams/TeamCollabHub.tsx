"use client";

import { Pin, PinOff, AlertOctagon } from "lucide-react";
import { personName } from "../../lib/person-name";
import { useUnpinTask } from "../../hooks/useTeamDashboard";
import type { TeamDashboardDTO } from "@axon/shared-types";

type TeamCollabHubProps = {
  dashboard: TeamDashboardDTO;
  teamId: string;
};

function getInitial(name: string | null): string {
  if (name) return name.charAt(0).toUpperCase();
  return "?";
}

function getInitialColor(name: string | null): string {
  const str = name ?? "unknown";
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 50%, 45%)`;
}

function StatusBadge({ status }: { status: string }) {
  const colorMap: Record<string, string> = {
    done: "bg-success/15 text-success",
    in_progress: "bg-info/15 text-info",
    todo: "bg-surface-2 text-text-muted",
    blocked: "bg-danger/15 text-danger",
  };
  const cls = colorMap[status] ?? "bg-surface-2 text-text-muted";
  return (
    <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${cls}`}>
      {status.replace("_", " ")}
    </span>
  );
}

export function TeamCollabHub({ dashboard, teamId }: TeamCollabHubProps) {
  const unpinMutation = useUnpinTask(teamId);

  return (
    <div className="space-y-6">
      {/* Current Focus */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <h3 className="text-sm font-medium text-text mb-3">Current Focus</h3>
        <div className="space-y-2">
          {dashboard.members.map((member) => (
            <div
              key={member.id}
              className="flex items-center gap-3 py-2 px-3 rounded-md bg-surface-2/50"
            >
              <div
                className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium text-white flex-shrink-0"
                style={{ backgroundColor: getInitialColor(member.name) }}
              >
                {getInitial(member.name)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-text truncate">
                  {personName(member)}
                </p>
                {member.currentFocus ? (
                  <div className="flex items-center gap-2 mt-0.5">
                    <p className="text-xs text-text-muted truncate">
                      {member.currentFocus.title}
                    </p>
                    <span className="text-[10px] text-text-muted flex-shrink-0">
                      {member.currentFocus.projectName}
                    </span>
                    <StatusBadge status={member.currentFocus.status} />
                  </div>
                ) : (
                  <p className="text-xs text-text-muted mt-0.5">No active task</p>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Pinned Tasks */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2 mb-3">
          <Pin size={14} className="text-accent" />
          <h3 className="text-sm font-medium text-text">Pinned Tasks</h3>
        </div>
        {dashboard.pinnedTasks.length === 0 ? (
          <p className="text-sm text-text-muted text-center py-4">No pinned tasks</p>
        ) : (
          <div className="space-y-2">
            {dashboard.pinnedTasks.map((task) => (
              <div
                key={task.id}
                className="flex items-center gap-3 py-2 px-3 rounded-md bg-surface-2/50 group"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-text truncate">{task.title}</p>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-xs text-text-muted">{task.projectName}</span>
                    <StatusBadge status={task.status} />
                  </div>
                </div>
                {dashboard.mayPin && <button
                  type="button"
                  onClick={() => unpinMutation.mutate(task.taskId)}
                  disabled={unpinMutation.isPending}
                  className="opacity-0 group-hover:opacity-100 p-1 text-text-muted hover:text-danger transition-all"
                  title="Unpin task"
                >
                  <PinOff size={14} />
                </button>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Blockers */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2 mb-3">
          <AlertOctagon size={14} className="text-danger" />
          <h3 className="text-sm font-medium text-text">Blockers</h3>
        </div>
        {dashboard.blockers.length === 0 ? (
          <div className="text-center py-4">
            <p className="text-sm text-success">No blockers -- great!</p>
          </div>
        ) : (
          <div className="space-y-2">
            {dashboard.blockers.map((blocker) => (
              <div
                key={blocker.id}
                className="flex items-center gap-3 py-2 px-3 rounded-md bg-danger/5 border border-danger/10"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-text truncate">{blocker.title}</p>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-xs text-text-muted">{blocker.projectName}</span>
                    {blocker.assigneeName && (
                      <span className="text-xs text-text-muted">
                        {blocker.assigneeName}
                      </span>
                    )}
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-danger/15 text-danger">
                      Blocked
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
