"use client";

import type { TeamMemberWorkloadDTO } from "@axon/shared-types";

type TeamWorkloadProps = {
  members: TeamMemberWorkloadDTO[];
};

function getInitial(name: string | null, email: string): string {
  if (name) return name.charAt(0).toUpperCase();
  return email.charAt(0).toUpperCase();
}

function getInitialColor(name: string | null, email: string): string {
  const str = name ?? email;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 50%, 45%)`;
}

export function TeamWorkload({ members }: TeamWorkloadProps) {
  if (members.length === 0) {
    return (
      <div className="text-center py-8">
        <p className="text-sm text-text-muted">No team members</p>
      </div>
    );
  }

  const maxOpen = Math.max(...members.map((m) => m.openTasks), 1);
  const avgOpen = members.reduce((sum, m) => sum + m.openTasks, 0) / members.length;

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium text-text">Member Workload</h3>
      <div className="space-y-2">
        {members.map((member) => {
          const barWidth = Math.round((member.openTasks / maxOpen) * 100);
          const barColor = member.isOverloaded
            ? "bg-danger"
            : member.openTasks > avgOpen * 1.5
              ? "bg-warning"
              : "bg-success";

          return (
            <div
              key={member.id}
              className="rounded-lg border border-border bg-surface p-3 space-y-2"
            >
              {/* Member info */}
              <div className="flex items-center gap-3">
                <div
                  className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-medium text-white flex-shrink-0"
                  style={{ backgroundColor: getInitialColor(member.name, member.email) }}
                >
                  {getInitial(member.name, member.email)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-text truncate">
                    {member.name ?? member.email}
                  </p>
                  <p className="text-xs text-text-muted truncate">{member.email}</p>
                </div>
              </div>

              {/* Workload bar */}
              <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
                <div
                  className={`h-full rounded-full ${barColor} transition-all duration-300`}
                  style={{ width: `${barWidth}%` }}
                />
              </div>

              {/* Stats */}
              <div className="flex items-center gap-3 text-xs">
                <span className="text-text-muted">
                  <span className="text-text font-medium">{member.openTasks}</span> open
                </span>
                <span className="text-text-muted">
                  <span className={member.overdueTasks > 0 ? "text-danger font-medium" : "text-text font-medium"}>
                    {member.overdueTasks}
                  </span>{" "}
                  overdue
                </span>
                <span className="text-text-muted">
                  <span className="text-text font-medium">{member.inProgressTasks}</span> in progress
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
