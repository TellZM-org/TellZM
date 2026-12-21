"use client";

import { formatDistanceToNow } from "date-fns";
import type { TeamActivityDTO } from "@axon/shared-types";

type TeamActivityFeedProps = {
  activity: TeamActivityDTO[];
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

function describeAction(type: string, after?: string): string {
  switch (type) {
    case "status_changed":
      return `changed status to ${after ?? "unknown"}`;
    case "task.completed":
      return "completed task";
    case "task.created":
      return "created task";
    default:
      return type;
  }
}

export function TeamActivityFeed({ activity }: TeamActivityFeedProps) {
  if (activity.length === 0) {
    return (
      <div className="text-center py-8">
        <p className="text-sm text-text-muted">No recent activity</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium text-text">Recent Activity</h3>
      <div className="space-y-0">
        {activity.map((entry, index) => (
          <div key={entry.id}>
            <div className="flex items-start gap-3 py-3">
              {/* Avatar */}
              <div
                className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium text-white flex-shrink-0 mt-0.5"
                style={{ backgroundColor: getInitialColor(entry.actorName) }}
              >
                {getInitial(entry.actorName)}
              </div>

              {/* Content */}
              <div className="flex-1 min-w-0">
                <p className="text-sm text-text">
                  <span className="font-medium">{entry.actorName ?? "Unknown"}</span>{" "}
                  <span className="text-text-muted">{describeAction(entry.type, entry.after)}</span>
                </p>
                <p className="text-sm text-accent truncate mt-0.5">{entry.taskTitle}</p>
              </div>

              {/* Timestamp */}
              <span className="text-xs text-text-muted flex-shrink-0">
                {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
              </span>
            </div>

            {/* Separator */}
            {index < activity.length - 1 && (
              <div className="border-b border-border" />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
